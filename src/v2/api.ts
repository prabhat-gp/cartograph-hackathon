// V2 REST API, mounted at /api/v2 on the same router as V1 (so the host,
// origin, secret-prefix and public-mode rules all apply).
//
//   GET  /projects                          every scanned repository
//   POST /scan             {repo, branch?}  clone + inventory (no model)
//   GET  /jobs/:id                          job progress
//   GET  /projects/:key                     breakdown, connections, entry index
//   GET  /projects/:key/architecture        modules and outside systems, read from the code
//   GET  /projects/:key/blueprint           the code drawn (?entry= | ?functionality= | ?epic= | ?area= | ?part=)
//   GET  /projects/:key/elements            search the inventory (?q=&kind=&view=unreached)
//   GET  /projects/:key/elements/:id        one element: links, slice, code
//   GET  /projects/:key/files               files (?status=unread)
//   POST /projects/:key/analyze {full?}     agents break the application down
//   POST /projects/:key/edit    {op…}       shape functionalities, epics, areas, stories
//   POST /projects/:key/target  {target}    the stack being migrated to
//   POST /projects/:key/stories {epicIds}   Story Writer for approved epics
//   GET  /projects/:key/export.csv|.md      approved epics (and stories) for Jira
import express, { type Request, type Response, type Router } from "express";
import { resolveRepo } from "../server/repo";
import { assertPublicRepo, isRemote, localRepoAllowed, takeMapBudget, takeVisitorCall, visitorOf, withCaller } from "../server/security";
import { buildArchitecture } from "./architecture";
import { buildBlueprint } from "./blueprint";
import { codeParts } from "./codeParts";
import { connections } from "./connections";
import type { InventoryElement } from "./inventory/types";
import { excerpts, getJob, runningJob, startAnalyze, startScan, startStories } from "./jobs";
import { type Project, breakdown, listProjects, loadInventory, loadProject, saveProject } from "./project";
import { ReviewError, applyEdit, exportEpics } from "./review";
import { allSlices, unreached } from "./slices";

function fail(res: Response, status: number, error: string) {
  res.status(status).json({ error });
}

function limited(req: Request, res: Response, action: string): boolean {
  if (isRemote(req) && !takeVisitorCall(visitorOf(req), action)) {
    fail(res, 429, "You've reached this demo's hourly limit for that action. Try again later.");
    return true;
  }
  return false;
}

const unreachedCache = new WeakMap<object, InventoryElement[]>();
const unreachedOf = (inv: NonNullable<ReturnType<typeof loadInventory>>) => {
  let list = unreachedCache.get(inv);
  if (!list) unreachedCache.set(inv, (list = unreached(inv, allSlices(inv))));
  return list;
};

function summary(p: Project) {
  const inv = loadInventory(p.key);
  const b = inv ? breakdown(p, inv) : undefined;
  return {
    key: p.key, repo: p.repo, sha: p.sha, scannedAt: p.scannedAt, stack: p.stack, summary: p.summary,
    stats: inv?.stats,
    breakdown: b && { ...b, unplacedEntries: b.unplacedEntries.length, withoutEpic: b.withoutEpic.length },
    areas: p.areas.length,
    epics: p.epics.length,
    approvedEpics: p.epics.filter((e) => e.status === "approved").length,
    job: runningJob(p.key)?.id,
  };
}

export function v2Router(): Router {
  const r = express.Router();
  r.use(express.json({ limit: "1mb" }));
  const project = (req: Request, res: Response): Project | undefined => {
    const p = loadProject(String(req.params.key));
    if (!p) fail(res, 404, "No V2 project for that repository. Scan it first.");
    return p;
  };
  const inventory = (p: Project, res: Response) => {
    const inv = loadInventory(p.key);
    if (!inv) fail(res, 404, "No inventory yet. Scan the repository.");
    return inv;
  };
  const guard = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response) =>
    withCaller(req, async () => {
      try {
        await fn(req, res);
      } catch (error) {
        if (!res.headersSent) fail(res, error instanceof ReviewError ? 400 : 500, (error as Error).message);
      }
    });

  r.get("/projects", guard((_req, res) => {
    res.json({ projects: listProjects().map(summary) });
  }));

  r.post("/scan", guard(async (req, res) => {
    let repo;
    try {
      repo = resolveRepo(String(req.body?.repo ?? ""));
    } catch (error) {
      return fail(res, 400, (error as Error).message);
    }
    if (repo.source === "local" && !localRepoAllowed(repo.location)) return fail(res, 403, "Remote callers may only scan GitHub repositories.");
    try {
      await assertPublicRepo(repo.name);
    } catch (error) {
      return fail(res, 400, (error as Error).message);
    }
    if (limited(req, res, "v2_scan")) return;
    const busy = runningJob(repo.key);
    if (busy && busy.kind !== "scan") return fail(res, 409, `The ${busy.kind === "analyze" ? "agents are working on this breakdown" : "Story Writer is running"}. Scan again when it finishes.`);
    const job = startScan(repo, req.body?.branch ? String(req.body.branch) : undefined);
    res.status(202).json({ jobId: job.id, key: repo.key });
  }));

  r.get("/jobs/:id", guard((req, res) => {
    const job = getJob(String(req.params.id));
    if (!job) return fail(res, 404, "No such job (the server may have restarted).");
    res.json(job);
  }));

  r.get("/projects/:key", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    const byId = new Map(inv.elements.map((e) => [e.id, e]));
    const entryIndex = inv.entryPoints.map((id) => {
      const el = byId.get(id)!;
      return { id, kind: el.kind, name: el.name, file: el.file, line: el.line, http: (el.meta?.http as string[] | undefined)?.[0] ?? (el.meta?.path as string | undefined) ?? (el.meta?.schedule as string | undefined) };
    });
    const parts = codeParts(inv).map((c) => ({ id: c.id, label: c.label, entries: c.entryIds.length }));
    res.json({ project: p, summary: summary(p), breakdown: breakdown(p, inv), connections: connections(p, inv), entryIndex, parts, unreached: unreachedOf(inv).length });
  }));

  r.get("/projects/:key/blueprint", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    const entriesOf = (fids: string[]) => p.functionalities.filter((f) => fids.includes(f.id)).flatMap((f) => f.entryIds);
    let focus: string[] | undefined;
    if (req.query.entry) focus = [String(req.query.entry)];
    else if (req.query.functionality) focus = entriesOf([String(req.query.functionality)]);
    else if (req.query.epic) focus = entriesOf(p.epics.find((e) => e.id === String(req.query.epic))?.functionalityIds ?? []);
    else if (req.query.area) focus = entriesOf(p.epics.filter((e) => e.areaId === String(req.query.area)).flatMap((e) => e.functionalityIds));
    else if (req.query.part) focus = codeParts(inv).find((c) => c.id === String(req.query.part))?.entryIds ?? [];
    if (focus && !focus.length) return fail(res, 404, "Nothing to draw for that selection.");
    const limit = Math.min(400, Math.max(20, Number(req.query.limit) || 160));
    res.json(buildBlueprint(inv, { focus, limit }));
  }));

  r.get("/projects/:key/architecture", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    res.json(buildArchitecture(inv, p.repo));
  }));

  r.get("/projects/:key/elements", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    const kind = req.query.kind ? String(req.query.kind) : undefined;
    const q = req.query.q ? String(req.query.q).toLowerCase() : undefined;
    let list: InventoryElement[] = req.query.view === "unreached" ? unreachedOf(inv) : inv.elements;
    if (kind) list = list.filter((e) => e.kind === kind);
    if (q) list = list.filter((e) => e.name.toLowerCase().includes(q) || e.file.toLowerCase().includes(q) || JSON.stringify(e.meta ?? {}).toLowerCase().includes(q));
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 50) || 50));
    res.json({ total: list.length, offset, elements: list.slice(offset, offset + limit) });
  }));

  r.get("/projects/:key/elements/:id", guard(async (req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    const id = String(req.params.id);
    const byId = new Map(inv.elements.map((e) => [e.id, e]));
    const el = byId.get(id);
    if (!el) return fail(res, 404, "No such element");
    const brief = (x: string) => {
      const e = byId.get(x);
      return e ? { id: e.id, kind: e.kind, name: e.name, file: e.file, line: e.line } : { id: x, kind: "unknown", name: x, file: "", line: 0 };
    };
    const outgoing = inv.links.filter((l) => l.from === id).map((l) => ({ ...l, target: brief(l.to) }));
    const incoming = inv.links.filter((l) => l.to === id).map((l) => ({ ...l, source: brief(l.from) }));
    const isEntry = inv.entryPoints.includes(id);
    const slice = isEntry ? allSlices(inv).get(id)?.steps.map((s) => ({ ...s, element: brief(s.id) })) : undefined;
    const code = (await excerpts(p, inv, [id], 120)).get(id);
    const functionality = isEntry ? p.functionalities.find((f) => f.entryIds.includes(id)) : undefined;
    res.json({ element: el, outgoing, incoming, slice, code, entry: isEntry ? p.entries[id] ?? null : undefined, functionality: functionality && { id: functionality.id, name: functionality.name } });
  }));

  r.get("/projects/:key/files", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    const status = req.query.status ? String(req.query.status) : undefined;
    const list = status ? inv.files.filter((f) => f.status === status) : inv.files;
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    res.json({ total: list.length, offset, files: list.slice(offset, offset + 500) });
  }));

  r.post("/projects/:key/analyze", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    if (!loadInventory(p.key)) return fail(res, 400, "Scan the repository first");
    const busy = runningJob(p.key);
    if (busy) return busy.kind === "analyze" ? res.status(202).json({ jobId: busy.id }) : fail(res, 409, `A ${busy.kind} job is running for this repository. Try again when it finishes.`);
    if (limited(req, res, "v2_analyze")) return;
    if (!takeMapBudget("v2")) return fail(res, 429, "Today's budget for model runs is used up (CARTOGRAPH_MAX_V2_RUNS_PER_DAY). Try again tomorrow.");
    const job = startAnalyze(p, { full: !!req.body?.full });
    res.status(202).json({ jobId: job.id });
  }));

  r.post("/projects/:key/edit", guard(async (req, res) => {
    const p = project(req, res);
    if (!p) return;
    const inv = inventory(p, res);
    if (!inv) return;
    if (runningJob(p.key)?.kind === "analyze") return fail(res, 409, "The agents are working on this breakdown. Edit it when they finish.");
    const detail = applyEdit(p, inv, req.body);
    await saveProject(p);
    res.json({ ok: true, detail });
  }));

  r.post("/projects/:key/target", guard(async (req, res) => {
    const p = project(req, res);
    if (!p) return;
    p.target = String(req.body?.target ?? "").trim().slice(0, 300);
    await saveProject(p);
    res.json({ ok: true, target: p.target });
  }));

  r.post("/projects/:key/stories", guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    if (runningJob(p.key)) return fail(res, 409, "Another job is running for this repository. Try again when it finishes.");
    const ids: string[] = Array.isArray(req.body?.epicIds) ? req.body.epicIds.map(String) : [];
    const ready = ids.filter((id) => p.epics.find((e) => e.id === id)?.status === "approved");
    if (!ready.length) return fail(res, 400, "Approve the epic first: stories are written only for approved epics.");
    if (limited(req, res, "v2_stories")) return;
    const job = startStories(p, ready);
    res.status(202).json({ jobId: job.id });
  }));

  const exporter = (format: "csv" | "md") => guard((req, res) => {
    const p = project(req, res);
    if (!p) return;
    const body = exportEpics(p, loadInventory(p.key), format);
    const name = `${p.repo.name.replace(/[^\w.-]+/g, "-")}-epics.${format}`;
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.type(format === "csv" ? "text/csv" : "text/markdown").send(body);
  });
  r.get("/projects/:key/export.csv", exporter("csv"));
  r.get("/projects/:key/export.md", exporter("md"));
  return r;
}
