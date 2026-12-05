// V2 end to end with a fake model: analysis → edits → epic approval (only on a
// complete breakdown) → stories → export, plus the HTTP API against a real git repository.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Asker } from "../src/v2/agents/run";

const tmp = mkdtempSync(path.join(os.tmpdir(), "cartograph-v2-"));
process.env.CARTOGRAPH_DATA_DIR = path.join(tmp, "data");
delete process.env.CARTOGRAPH_PUBLIC;

const { buildInventory } = await import("../src/v2/inventory");
const { analyze } = await import("../src/v2/agents/analyze");
const { writeStories } = await import("../src/v2/agents/stories");
const { breakdown, emptyProject } = await import("../src/v2/project");
const { connections } = await import("../src/v2/connections");
const { applyEdit, exportEpics, ReviewError } = await import("../src/v2/review");
type Project = import("../src/v2/project").Project;

const FIXTURE = path.join(__dirname, "fixtures", "v2", "accelerator");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
const files = walk(FIXTURE).map((p) => ({ path: path.relative(FIXTURE, p), content: readFileSync(p, "utf8") }));
const inv = buildInventory("acme/store", "abc1234", files);

const refsIn = (input: string, prefix: "e" | "x" | "f") => [...new Set([...input.matchAll(new RegExp(`\\b${prefix}\\d+\\b`, "g"))].map((m) => m[0]))];

/** A model that answers every agent sensibly from the refs in its input. */
function fakeModel(opts: { failCartographer?: boolean; failPlanner?: boolean; bogusCitation?: boolean; skipEntry?: boolean } = {}): Asker & { calls: string[] } {
  const calls: string[] = [];
  const ask = (async (call) => {
    calls.push(call.label);
    switch (call.agent) {
      case "scout":
        return { summary: "A B2C storefront.", actors: ["Shopper", "System"], areas: [{ id: "storefront", name: "Storefront", description: "Cart, vouchers." }, { id: "ops", name: "Back office", description: "Jobs, processes and events." }] };
      case "reader": {
        const entries = refsIn(call.input.split("\n\n").slice(1).join("\n\n"), "e").filter((r) => call.input.includes(`ENTRY ${r}\n`));
        return { entries: entries.map((ref) => {
          const block = call.input.slice(call.input.indexOf(`ENTRY ${ref}\n`)).split("\nENTRY ")[0];
          const back = /cronjob|business-process|event-listener/.test(block.split("\n")[1] ?? "");
          return { ref, title: `Do ${ref}`, summary: `Summary of ${ref}`, actor: back ? "System" : "Shopper", area: back ? "ops" : "storefront" };
        }) };
      }
      case "cartographer": {
        if (opts.failCartographer) throw new Error("provider down");
        // One functionality per entry point.
        return { functionalities: refsIn(call.input.split("Entry points:")[1], "e").map((r) => ({ id: null, name: `Functionality ${r}`, description: "d", actor: "Shopper", refs: [r] })) };
      }
      case "epic-planner": {
        if (opts.failPlanner) throw new Error("provider down");
        const refs = refsIn(call.input.split("Functionalities:")[1], "f");
        return { epics: [{ id: null, name: call.input.includes("Back office") ? "Housekeeping" : "Cart", description: "d", refs }] };
      }
      case "story-writer": {
        const entries = [...call.input.matchAll(/^ENTRY (e\d+):/gm)].map((m) => m[1]);
        const xs = refsIn(call.input, "x");
        const only = call.input.includes("Write stories ONLY") ? refsIn(call.input.split("Write stories ONLY")[1], "e") : entries;
        const covered = opts.skipEntry && !call.input.includes("Write stories ONLY") ? only.slice(0, -1) : only;
        return {
          stories: covered.map((e, i) => ({
            ref: `s${i + 1}`, title: `Story for ${e}`, userStory: "As a shopper, I want x, so that y.", technical: `Change ${xs[0]}`,
            acceptance: ["a", "b", "c"], elements: [xs[i % xs.length], ...(opts.bogusCitation ? ["x999"] : [])], entries: [e], dependsOn: i ? ["s1"] : [], size: "M",
          })),
        };
      }
    }
  }) as Asker & { calls: string[] };
  ask.calls = calls;
  return ask;
}

const fresh = (): Project => emptyProject({ key: "acme__store", source: "github", name: "acme/store", location: "x" }, inv.sha);
const analysed = async (ask: Asker = fakeModel()) => {
  const p = fresh();
  Object.assign(p, await analyze(inv, p, new Map(), { ask }));
  return p;
};

describe("analysis", () => {
  it("breaks the application down completely: areas, epics, functionalities", async () => {
    const p = await analysed();
    expect(breakdown(p, inv).complete).toBe(true);
    expect(p.areas.map((a) => a.name).sort()).toEqual(["Back office", "Storefront"]);
    expect(p.functionalities).toHaveLength(5);
    expect(p.epics.map((e) => e.name).sort()).toEqual(["Cart", "Housekeeping"]);
    expect(Object.values(p.entries).every((e) => e.by === "agent")).toBe(true);
  });

  it("fills in by rule when agents fail, so nothing is left out", async () => {
    const p = await analysed(fakeModel({ failCartographer: true, failPlanner: true }));
    expect(breakdown(p, inv).complete).toBe(true);
    expect(p.functionalities.every((f) => f.by === "rule")).toBe(true);
    expect(p.epics.every((e) => e.by === "rule")).toBe(true);
    // The rule keeps a page's GET and POST apart only when their paths differ.
    expect(p.functionalities).toHaveLength(5);
  });

  it("works with no model at all", async () => {
    const p = await analysed((async () => { throw new Error("no key"); }) as Asker);
    expect(breakdown(p, inv).complete).toBe(true);
    expect(Object.values(p.entries).every((e) => e.by === "rule" && e.title)).toBe(true);
  });

  it("reopens an approved epic that gains a functionality in a later run", async () => {
    const p = await analysed();
    const cart = p.epics.find((e) => e.name === "Cart")!;
    applyEdit(p, inv, { op: "approve-epic", id: cart.id });
    // Pretend the last entry point of the cart was never placed, then run the agents for new entry points.
    const f = p.functionalities.find((x) => cart.functionalityIds.includes(x.id))!;
    cart.functionalityIds = cart.functionalityIds.filter((id) => id !== f.id);
    p.functionalities = p.functionalities.filter((x) => x.id !== f.id);
    const asker: Asker = (async (call) => {
      if (call.agent === "reader") return fakeModel()(call);
      if (call.agent === "cartographer") return { functionalities: [{ id: null, name: "Again", description: "d", actor: "Shopper", refs: refsIn(call.input.split("Entry points:")[1], "e") }] };
      return { epics: [{ id: cart.id, name: "Cart", description: "d", refs: refsIn(call.input.split("Functionalities:")[1], "f") }] };
    }) as Asker;
    const run = await analyze(inv, p, new Map(), { ask: asker });
    expect(run.reopened).toContain("Cart");
    expect(run.epics.find((e) => e.id === cart.id)!.status).toBe("draft");
  });

  it("survives entry points that name an area a person deleted", async () => {
    const p = await analysed();
    const epic = p.epics.find((e) => e.name === "Cart")!;
    applyEdit(p, inv, { op: "delete-epic", id: epic.id });
    p.areas = p.areas.filter((a) => a.id !== epic.areaId);
    const run = await analyze(inv, p, new Map(), { ask: fakeModel() });
    expect(run.epics.some((e) => e.areaId === epic.areaId)).toBe(true);
    expect(run.areas.some((a) => a.id === epic.areaId)).toBe(true);
  });

  it("connects functionalities that share code and orders epics", async () => {
    const p = await analysed();
    const c = connections(p, inv);
    const onCartPage = new Set(p.functionalities.filter((f) => f.entryIds.some((id) => id.includes("CartPageController#"))).map((f) => f.id));
    expect(onCartPage.size).toBe(2);
    const pair = c.functionalities.find((l) => onCartPage.has(l.a) && onCartPage.has(l.b));
    expect(pair?.shared).toContain("CartPageController");
    expect(c.order).toHaveLength(p.epics.length);
  });
});

describe("review", () => {
  it("approves an epic only when the breakdown is complete, and reopens it on change", async () => {
    const p = await analysed();
    const cart = p.epics.find((e) => e.name === "Cart")!;
    const f = cart.functionalityIds[0];
    applyEdit(p, inv, { op: "move-functionalities", ids: [f], toEpicId: null });
    expect(() => applyEdit(p, inv, { op: "approve-epic", id: cart.id })).toThrow(/not in an epic yet/);
    applyEdit(p, inv, { op: "set-out-of-scope", id: f, outOfScope: true });
    applyEdit(p, inv, { op: "approve-epic", id: cart.id });
    expect(cart.status).toBe("approved");
    applyEdit(p, inv, { op: "set-out-of-scope", id: f, outOfScope: false });
    applyEdit(p, inv, { op: "move-functionalities", ids: [f], toEpicId: cart.id });
    expect(cart.status).toBe("draft");
    expect(p.history.map((h) => h.action)).toContain("epic reopened");
  });

  it("migrating a functionality again puts it back in the epic it left", async () => {
    const p = await analysed();
    const cart = p.epics.find((e) => e.name === "Cart")!;
    const f = cart.functionalityIds[0];
    applyEdit(p, inv, { op: "set-out-of-scope", id: f, outOfScope: true });
    expect(cart.functionalityIds).not.toContain(f);
    applyEdit(p, inv, { op: "set-out-of-scope", id: f, outOfScope: false });
    expect(cart.functionalityIds).toContain(f);
    expect(p.functionalities.find((x) => x.id === f)!.formerEpicId).toBeUndefined();
    // If its epic was deleted meanwhile, it waits for a new one instead.
    applyEdit(p, inv, { op: "set-out-of-scope", id: f, outOfScope: true });
    applyEdit(p, inv, { op: "delete-epic", id: cart.id });
    applyEdit(p, inv, { op: "set-out-of-scope", id: f, outOfScope: false });
    expect(p.epics.some((e) => e.functionalityIds.includes(f))).toBe(false);
  });

  it("merges and splits functionalities, and rejects unknown entry points", async () => {
    const p = await analysed();
    const [a, b] = p.functionalities;
    applyEdit(p, inv, { op: "merge-functionalities", ids: [b.id], intoId: a.id });
    expect(p.functionalities).toHaveLength(4);
    applyEdit(p, inv, { op: "split-functionality", id: a.id, name: "Split", entryIds: [a.entryIds[1]] });
    expect(p.functionalities).toHaveLength(5);
    expect(breakdown(p, inv).complete).toBe(true);
    expect(() => applyEdit(p, inv, { op: "new-functionality", name: "x", entryIds: ["java:made.Up#x"] })).toThrow(ReviewError);
  });

  it("rejects a bad name before changing anything", async () => {
    const p = await analysed();
    const before = JSON.stringify(p.functionalities);
    const [a] = p.functionalities;
    const other = p.functionalities.find((f) => f !== a)!;
    expect(() => applyEdit(p, inv, { op: "new-functionality", name: "  ", entryIds: [a.entryIds[0]] })).toThrow(/name is required/);
    expect(() => applyEdit(p, inv, { op: "new-epic", areaId: p.areas[0].id, name: "", functionalityIds: [other.id] })).toThrow(/name is required/);
    expect(JSON.stringify(p.functionalities)).toBe(before);
    expect(p.epics.some((e) => e.functionalityIds.includes(other.id))).toBe(true);
    const two = p.functionalities.find((f) => f.entryIds.length > 1);
    if (two) {
      expect(() => applyEdit(p, inv, { op: "split-functionality", id: two.id, name: "", entryIds: [two.entryIds[0]] })).toThrow(/name is required/);
      expect(JSON.stringify(p.functionalities)).toBe(before);
    }
  });

  it("manages areas: an area with epics can't be deleted", async () => {
    const p = await analysed();
    applyEdit(p, inv, { op: "new-area", name: "Payments" });
    const pay = p.areas.find((a) => a.name === "Payments")!;
    applyEdit(p, inv, { op: "move-epic", id: p.epics[0].id, toAreaId: pay.id });
    expect(() => applyEdit(p, inv, { op: "delete-area", id: pay.id })).toThrow(/Move or delete/);
  });
});

describe("stories", () => {
  const approvedCart = async () => {
    const p = await analysed();
    const epic = p.epics.find((e) => e.name === "Cart")!;
    applyEdit(p, inv, { op: "approve-epic", id: epic.id });
    const area = p.areas.find((a) => a.id === epic.areaId);
    const entryIds = p.functionalities.filter((f) => epic.functionalityIds.includes(f.id)).flatMap((f) => f.entryIds);
    return { p, epic, area, entryIds };
  };

  it("drops citations to code that doesn't exist, and keeps the rest", async () => {
    const { p, epic, area, entryIds } = await approvedCart();
    const { stories } = await writeStories({ inv, project: p, area, epic, excerpts: new Map(), target: "Next.js + OCC" }, { ask: fakeModel({ bogusCitation: true }) });
    expect(stories.length).toBe(entryIds.length);
    expect(stories.every((s) => s.elements.every((id) => inv.elements.some((e) => e.id === id)))).toBe(true);
    expect(stories[0].notes?.[0]).toMatch(/doesn't exist removed/);
    expect(stories[1].dependsOn).toEqual([stories[0].id]);
  });

  it("asks again for entry points no story covers", async () => {
    const { p, epic, area, entryIds } = await approvedCart();
    const ask = fakeModel({ skipEntry: true });
    const { stories } = await writeStories({ inv, project: p, area, epic, excerpts: new Map(), target: "" }, { ask });
    expect(new Set(ask.calls.filter((c) => c.startsWith("story-writer")))).toHaveLength(2); // first answer + one repair (each asks two tiers)
    expect(new Set(stories.flatMap((s) => s.entries))).toEqual(new Set(entryIds));
  });

  it("writes rule stories when the model is down, flagged for rewriting", async () => {
    const { p, epic, area } = await approvedCart();
    const { stories, notes } = await writeStories({ inv, project: p, area, epic, excerpts: new Map(), target: "" }, { ask: async () => { throw new Error("down"); } });
    expect(notes[0]).toMatch(/failed/);
    expect(stories.every((s) => s.by === "rule" && s.elements.length > 0)).toBe(true);
  });

  it("exports approved epics with their stories as a Jira CSV and Markdown", async () => {
    const { p, epic, area } = await approvedCart();
    epic.stories = (await writeStories({ inv, project: p, area, epic, excerpts: new Map(), target: "" }, { ask: fakeModel() })).stories;
    const csv = exportEpics(p, inv, "csv");
    const rows = csv.trim().split("\r\n");
    expect(rows[0]).toBe("Issue Id,Parent Id,Issue Type,Summary,Description,Labels,Story Points");
    expect(rows[1]).toMatch(/^1,,Epic,Cart,/);
    expect(csv).toMatch(/\r\n2,1,Story,Story for Do e\d+,"As a shopper/); // refs in text become names
    expect(csv).toContain("CartPageController.java:");
    expect(csv).not.toContain("Housekeeping"); // not approved
    const md = exportEpics(p, inv, "md");
    expect(md).toContain("## Storefront");
    expect(md).toContain("### Epic: Cart");
    expect(md).toContain("**Acceptance criteria**");
  });
});

describe("HTTP API", () => {
  let base = "";
  let close: () => void = () => undefined;
  const repoDir = path.join(tmp, "acme-repo");
  beforeAll(async () => {
    cpSync(FIXTURE, repoDir, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "pipe" });
    git("init", "-q");
    git("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    const { setAsker } = await import("../src/v2/jobs");
    setAsker(fakeModel());
    const { createApp } = await import("../src/server/app");
    const server = createApp({ port: 0 }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => {
    close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
  };
  const wait = async (jobId: string) => {
    for (let i = 0; i < 200; i++) {
      const { body } = await call("GET", `/api/v2/jobs/${jobId}`);
      if (body.status !== "running") return body;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("job timed out");
  };

  it("scans, analyzes, approves epics, writes stories and exports", async () => {
    const scan = await call("POST", "/api/v2/scan", { repo: repoDir });
    expect(scan.status).toBe(202);
    expect((await wait(scan.body.jobId)).status).toBe("done");
    const key = scan.body.key;
    let proj = await call("GET", `/api/v2/projects/${key}`);
    expect(proj.body.summary.stats.entryPoints).toBe(5);
    expect(proj.body.breakdown.complete).toBe(false);

    const els = await call("GET", `/api/v2/projects/${key}/elements?q=voucher`);
    expect(els.body.total).toBeGreaterThan(2);
    const one = await call("GET", `/api/v2/projects/${key}/elements/${encodeURIComponent("java:com.acme.storefront.controllers.pages.CartPageController#applyVoucher")}`);
    expect(one.body.code).toContain("voucherFacade.applyVoucher(code);");
    expect(one.body.slice.length).toBeGreaterThan(3);

    const an = await call("POST", `/api/v2/projects/${key}/analyze`, {});
    expect((await wait(an.body.jobId)).status).toBe("done");
    proj = await call("GET", `/api/v2/projects/${key}`);
    expect(proj.body.breakdown.complete).toBe(true);
    expect(proj.body.connections.order).toHaveLength(proj.body.project.epics.length);
    const epics: { id: string; name: string }[] = proj.body.project.epics;
    expect((await call("POST", `/api/v2/projects/${key}/edit`, { op: "bogus" })).status).toBe(400);
    expect((await call("POST", `/api/v2/projects/${key}/stories`, { epicIds: [epics[0].id] })).status).toBe(400); // not approved yet

    const bp = await call("GET", `/api/v2/projects/${key}/blueprint?epic=${epics[0].id}`);
    expect(bp.body.nodes.length).toBeGreaterThan(0);

    for (const e of epics) expect((await call("POST", `/api/v2/projects/${key}/edit`, { op: "approve-epic", id: e.id })).status).toBe(200);
    expect((await call("POST", `/api/v2/projects/${key}/target`, { target: "Next.js" })).status).toBe(200);
    const st = await call("POST", `/api/v2/projects/${key}/stories`, { epicIds: epics.map((e) => e.id) });
    expect(st.status).toBe(202);
    expect((await wait(st.body.jobId)).status).toBe("done");
    proj = await call("GET", `/api/v2/projects/${key}`);
    expect(proj.body.project.epics.every((e: { storiesFor?: { target: string } }) => e.storiesFor?.target === "Next.js")).toBe(true);
    const csv = await call("GET", `/api/v2/projects/${key}/export.csv`);
    expect(csv.status).toBe(200);
    expect(String(csv.body).split("\r\n").filter((l: string) => /^\d+,\d*,(Epic|Story),/.test(l)).length).toBeGreaterThanOrEqual(epics.length + 5);
  });

  it("refuses scans of local folders from remote callers", async () => {
    const res = await fetch(`${base}/api/v2/scan`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.5" }, body: JSON.stringify({ repo: repoDir }) });
    expect(res.status).toBe(404); // bare routes are local-only unless the server is public
  });
});

describe("storage keys", () => {
  it("never reads outside the v2 folder", async () => {
    const { loadProject, loadInventory } = await import("../src/v2/project");
    expect(loadProject("../../etc/passwd")).toBeUndefined();
    expect(loadInventory("..%2Fx")).toBeUndefined();
    expect(loadProject("a/b")).toBeUndefined();
  });
});
