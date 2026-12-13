// The V2 analysis, from inventory to a complete breakdown:
//   Scout         names the business areas and actors
//   Readers       describe every entry point from its code
//   Cartographer  groups entry points into functionalities, per area
//   Epic Planner  groups functionalities into epics, per area
// A failed or partial model answer never leaves a gap: rules fill in (marked
// by: "rule") so the person reviewing sees exactly what needs their eye.
import type { AgentRunStat } from "../../shared/graph";
import { connections } from "../connections";
import { humanize } from "../inventory/lex";
import type { Inventory, InventoryElement } from "../inventory/types";
import { type Area, type EntryNote, type Epic, type Functionality, type Project, breakdown, newId } from "../project";
import { allSlices, renderSlice } from "../slices";
import { CARTOGRAPHER_PROMPT, CartographerSchema, EPIC_PLANNER_PROMPT, EpicPlannerSchema, READER_PROMPT, ReaderSchema, SCOUT_PROMPT, ScoutSchema } from "./prompts";
import { type RunOptions, chunk, pool, runV2Agent } from "./run";

export interface AnalyzeResult {
  summary: string;
  entries: Record<string, EntryNote>;
  areas: Area[];
  functionalities: Functionality[];
  epics: Epic[];
  stats: AgentRunStat[];
  /** Entry points this run described. */
  analysed: number;
  /** Approved epics that gained functionalities and went back to draft. */
  reopened: string[];
}

const GENERIC_SEGMENTS = new Set(["api", "app", "v1", "v2", "v3", "rest", "occ", "public", "private", "internal", "view", "my-account", "{basesiteid}", "*"]);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "other";
const httpOf = (el: InventoryElement) => (Array.isArray(el.meta?.http) ? (el.meta!.http as string[])[0] : undefined);

/** Rule-based homes for an entry point, used whenever an agent didn't give one. */
export function ruleGroup(el: InventoryElement, byId: Map<string, InventoryElement>): { area: string; epic: string } {
  if (el.kind === "cronjob" || el.kind === "business-process" || el.kind === "event-listener") {
    return { area: "Back office & jobs", epic: el.kind === "cronjob" ? "Scheduled jobs" : el.kind === "business-process" ? "Business processes" : "Event handling" };
  }
  const path = httpOf(el)?.split(" ")[1] ?? (el.meta?.path as string | undefined) ?? "";
  const first = path.split("/").filter(Boolean).map((s) => s.toLowerCase()).find((s) => !GENERIC_SEGMENTS.has(s) && !s.startsWith(":") && !s.startsWith("{"));
  const owner = el.parent ? byId.get(el.parent) : undefined;
  const ownerName = owner?.name.replace(/(PageController|Controller|Resource|Endpoint|Api)$/, "");
  const area = first ? humanize(first) : ownerName ? humanize(ownerName) : "Home";
  return { area, epic: ownerName ? humanize(ownerName) : area };
}

function excerptOf(excerpts: Map<string, string>, id: string): string {
  const text = excerpts.get(id);
  return text ? `\n  code:\n${text.split("\n").slice(0, 24).map((l) => `    ${l}`).join("\n")}` : "";
}

const mostCommon = (values: string[]) => {
  const n = new Map<string, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
};

export async function analyze(inv: Inventory, project: Project, excerpts: Map<string, string>, opts: RunOptions & { full?: boolean; limit?: number } = {}): Promise<AnalyzeResult> {
  const stats: AgentRunStat[] = [];
  const run: RunOptions = { ...opts, stats };
  const progress = opts.onProgress ?? (() => undefined);
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const slices = allSlices(inv);
  const full = opts.full || project.functionalities.length === 0;
  const targets = (full ? [...inv.entryPoints] : breakdown(project, inv).unplacedEntries).slice(0, opts.limit ?? Infinity);
  const entries: Record<string, EntryNote> = full ? {} : structuredClone(project.entries);
  let areas: Area[] = full ? [] : structuredClone(project.areas);
  const functionalities: Functionality[] = full ? [] : structuredClone(project.functionalities);
  const epics: Epic[] = full ? [] : structuredClone(project.epics);
  let summary = project.summary;
  // An approved epic that gains something is no longer what was approved: back to draft, stories flagged.
  const reopened = new Set<string>();
  const reopen = (epic: Epic | undefined) => {
    if (!epic) return;
    if (epic.storiesFor) epic.storiesFor.outdated = true;
    if (epic.status === "approved") {
      epic.status = "draft";
      epic.approvedAt = undefined;
      reopened.add(epic.name);
    }
  };
  /** An area a person deleted can still be named by old entry points; bring it back rather than fail. */
  const areaById = (id: string): Area => {
    let area = areas.find((a) => a.id === id);
    if (!area) areas.push((area = { id, name: humanize(id), description: "" }));
    return area;
  };

  // ------------------------------------------------------------ Scout
  let actors: string[] = ["User", "System"];
  if (targets.length && areas.length === 0) {
    progress(`Scout · reading the inventory: ${inv.stats.elements} elements, ${inv.entryPoints.length} entry points`);
    const modules = inv.elements.filter((e) => e.kind === "extension").map((e) => e.name);
    const folders = new Map<string, number>();
    for (const el of inv.elements) {
      const key = el.file.split("/").slice(0, 3).join("/");
      folders.set(key, (folders.get(key) ?? 0) + 1);
    }
    const input = [
      `Repository: ${project.repo.name}`,
      `Stack: ${inv.stack.join(", ") || "unknown"}`,
      `Counts: ${Object.entries(inv.stats.byKind).map(([k, v]) => `${k} ${v}`).join(", ")}`,
      modules.length ? `Extensions/modules: ${modules.join(", ")}` : "",
      `Top folders: ${[...folders].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${k} (${v})`).join(", ")}`,
      `Entry points (${inv.entryPoints.length}${inv.entryPoints.length > 500 ? ", first 500 shown" : ""}):`,
      ...inv.entryPoints.slice(0, 500).map((id) => {
        const el = byId.get(id)!;
        const http = Array.isArray(el.meta?.http) ? ` ${(el.meta!.http as string[]).slice(0, 2).join(", ")}` : "";
        return `- [${el.kind}] ${el.name}${http}`;
      }),
    ].filter(Boolean).join("\n");
    try {
      const scout = await runV2Agent("scout", "scout", SCOUT_PROMPT, ScoutSchema, input, run);
      summary = scout.summary;
      actors = scout.actors.length ? scout.actors : actors;
      for (const a of scout.areas) {
        let id = slug(a.id || a.name);
        while (areas.some((x) => x.id === id)) id += "-2";
        areas.push({ id, name: a.name, description: a.description });
      }
      progress(`Scout · ${areas.length} areas: ${areas.map((a) => a.name).join(", ")}`);
    } catch (error) {
      opts.signal?.throwIfAborted();
      progress(`Scout · failed (${(error as Error).message.slice(0, 80)}); areas by rule`);
    }
  }
  const areaFor = (raw: string | undefined, el: InventoryElement): string => {
    if (raw) {
      const s = slug(raw);
      const hit = areas.find((a) => a.id === s || slug(a.name) === s);
      if (hit) return hit.id;
    }
    const name = ruleGroup(el, byId).area;
    const words = name.toLowerCase().split(/\s+/);
    const hit = areas.find((a) => words.some((w) => w.length > 2 && `${a.name} ${a.description}`.toLowerCase().includes(w)));
    if (hit) return hit.id;
    const id = slug(name);
    if (!areas.some((a) => a.id === id)) areas.push({ id, name, description: "" });
    return id;
  };

  // ------------------------------------------------------------ Readers
  const batches = chunk(targets, 10);
  if (targets.length) progress(`Readers · ${targets.length} entry points in ${batches.length} batches`);
  let done = 0;
  await pool(batches, 4, async (batch, b) => {
    const refs = new Map(batch.map((id, i) => [`e${i + 1}`, id]));
    const elementRefs = new Map<string, string>();
    const ref = (id: string) => {
      if (!elementRefs.has(id)) elementRefs.set(id, `x${elementRefs.size + 1}`);
      return elementRefs.get(id)!;
    };
    const input = [
      `Actors: ${actors.join(", ")}`,
      `Areas:\n${areas.map((a) => `- ${a.id}: ${a.name} (${a.description})`).join("\n") || "- other: Other"}`,
      "",
      ...[...refs].map(([r, id]) => `ENTRY ${r}\n${renderSlice(slices.get(id)!, byId, ref)}${excerptOf(excerpts, id)}`),
    ].join("\n");
    let answered = new Map<string, { title: string; summary: string; actor: string; area: string }>();
    try {
      const out = await runV2Agent("reader", `reader ${b + 1}/${batches.length}`, READER_PROMPT, ReaderSchema, input, run);
      answered = new Map(out.entries.filter((e) => refs.has(e.ref)).map((e) => [refs.get(e.ref)!, e]));
    } catch (error) {
      opts.signal?.throwIfAborted();
      progress(`Reader ${b + 1}/${batches.length} · failed (${(error as Error).message.slice(0, 60)}); titles by rule`);
    }
    for (const id of batch) {
      const el = byId.get(id)!;
      const a = answered.get(id);
      if (a && a.title.trim()) {
        entries[id] = { title: a.title.trim(), summary: a.summary.trim(), actor: a.actor.trim() || "User", area: areaFor(a.area, el), by: "agent" };
      } else {
        const http = httpOf(el);
        entries[id] = { title: humanize(el.name.split(".").pop()!), summary: `${el.kind} ${el.name}${http ? ` (${http})` : ""}.`, actor: el.kind === "endpoint" || el.kind === "route" ? "User" : "System", area: areaFor(undefined, el), by: "rule" };
      }
    }
    done += batch.length;
    progress(`Readers · ${done}/${targets.length} entry points described`);
  });

  // ------------------------------------------------------------ Cartographer: entry points → functionalities, per area
  const areaOf = (f: Functionality) => mostCommon(f.entryIds.map((id) => entries[id]?.area).filter((a): a is string => !!a)) ?? areaFor(undefined, byId.get(f.entryIds[0])!);
  const byArea = new Map<string, string[]>();
  for (const id of targets) byArea.set(entries[id].area, [...(byArea.get(entries[id].area) ?? []), id]);
  await pool([...byArea], 3, async ([areaId, ids]) => {
    const area = areaById(areaId);
    const existing = functionalities.filter((f) => areaOf(f) === areaId);
    for (const part of chunk(ids, 80)) {
      const refs = new Map(part.map((id, i) => [`e${i + 1}`, id]));
      const input = [
        `Area: ${area.name}${area.description ? ` — ${area.description}` : ""}`,
        existing.length ? `Existing functionalities:\n${existing.map((f) => `- id ${f.id}: ${f.name} — ${f.description}`).join("\n")}` : "Existing functionalities: none",
        "Entry points:",
        ...[...refs].map(([r, id]) => {
          const http = httpOf(byId.get(id)!);
          return `- ${r}: ${entries[id].title}${http ? ` [${http}]` : ""} — ${entries[id].summary} (actor: ${entries[id].actor})`;
        }),
      ].join("\n");
      const placed = new Set<string>();
      try {
        const out = await runV2Agent("cartographer", `cartographer ${area.name}`, CARTOGRAPHER_PROMPT, CartographerSchema, input, run);
        for (const f of out.functionalities) {
          const got = f.refs.map((r) => refs.get(r)).filter((id): id is string => !!id && !placed.has(id));
          if (!got.length) continue;
          got.forEach((id) => placed.add(id));
          const into = f.id ? existing.find((x) => x.id === f.id) : undefined;
          if (into) {
            into.entryIds.push(...got);
            reopen(epics.find((e) => e.functionalityIds.includes(into.id)));
          }
          else functionalities.push({ id: newId("f"), name: f.name.trim(), description: f.description.trim(), actor: f.actor.trim() || entries[got[0]].actor, entryIds: got, by: "agent" });
        }
        progress(`Cartographer · ${area.name}: ${placed.size} entry points in functionalities`);
      } catch (error) {
        opts.signal?.throwIfAborted();
        progress(`Cartographer · ${area.name} failed (${(error as Error).message.slice(0, 60)}); functionalities by rule`);
      }
      // Rule: what the agent left out becomes a functionality of its own; a GET and a
      // POST on the same path in the same class stay together (show form, submit form).
      const byKey = new Map<string, Functionality>();
      for (const id of part) {
        if (placed.has(id)) continue;
        const el = byId.get(id)!;
        const key = `${el.parent ?? id}|${httpOf(el)?.split(" ")[1] ?? id}`;
        const f = byKey.get(key);
        if (f) f.entryIds.push(id);
        else {
          const nf: Functionality = { id: newId("f"), name: entries[id].title, description: entries[id].summary, actor: entries[id].actor, entryIds: [id], by: "rule" };
          byKey.set(key, nf);
          functionalities.push(nf);
        }
      }
    }
  });

  // ------------------------------------------------------------ Epic Planner: functionalities → epics, per area
  const inEpic = new Set(epics.flatMap((e) => e.functionalityIds));
  const waiting = functionalities.filter((f) => !f.outOfScope && !inEpic.has(f.id));
  if (waiting.length) {
    const links = connections({ ...project, entries, functionalities, epics: [] }, inv).functionalities;
    const fname = new Map(functionalities.map((f) => [f.id, f.name]));
    const byAreaF = new Map<string, Functionality[]>();
    for (const f of waiting) byAreaF.set(areaOf(f), [...(byAreaF.get(areaOf(f)) ?? []), f]);
    await pool([...byAreaF], 3, async ([areaId, list]) => {
      const area = areaById(areaId);
      const existing = epics.filter((e) => e.areaId === areaId);
      for (const part of chunk(list, 120)) {
        const refs = new Map(part.map((f, i) => [`f${i + 1}`, f]));
        const input = [
          `Area: ${area.name}${area.description ? ` — ${area.description}` : ""}`,
          existing.length ? `Existing epics:\n${existing.map((e) => `- id ${e.id}: ${e.name} — ${e.description}`).join("\n")}` : "Existing epics: none",
          "Functionalities:",
          ...[...refs].map(([r, f]) => {
            const near = links.filter((l) => l.a === f.id || l.b === f.id).slice(0, 5).map((l) => fname.get(l.a === f.id ? l.b : l.a));
            return `- ${r}: ${f.name} — ${f.description}${near.length ? ` (shares code with: ${near.join("; ")})` : ""}`;
          }),
        ].join("\n");
        const placed = new Set<string>();
        try {
          const out = await runV2Agent("epic-planner", `epic planner ${area.name}`, EPIC_PLANNER_PROMPT, EpicPlannerSchema, input, run);
          for (const e of out.epics) {
            const got = e.refs.map((r) => refs.get(r)?.id).filter((id): id is string => !!id && !placed.has(id));
            if (!got.length) continue;
            got.forEach((id) => placed.add(id));
            const into = e.id ? existing.find((x) => x.id === e.id) : undefined;
            if (into) {
              into.functionalityIds.push(...got);
              reopen(into);
            }
            else epics.push({ id: newId("ep"), areaId, name: e.name.trim(), description: e.description.trim(), functionalityIds: got, status: "draft", by: "agent", stories: [] });
          }
          progress(`Epic Planner · ${area.name}: ${epics.filter((e) => e.areaId === areaId).length} epics`);
        } catch (error) {
          opts.signal?.throwIfAborted();
          progress(`Epic Planner · ${area.name} failed (${(error as Error).message.slice(0, 60)}); epics by rule`);
        }
        for (const f of part) {
          if (placed.has(f.id)) continue;
          const name = ruleGroup(byId.get(f.entryIds[0])!, byId).epic;
          let e = epics.find((x) => x.areaId === areaId && x.name === name && x.by === "rule");
          if (!e) epics.push((e = { id: newId("ep"), areaId, name, description: `Grouped by rule from the code (${name}). Check the name and contents.`, functionalityIds: [], status: "draft", by: "rule", stories: [] }));
          e.functionalityIds.push(f.id);
        }
      }
    });
  }

  // A fresh breakdown keeps only the areas something landed in; a person's empty areas survive an update.
  if (full) areas = areas.filter((a) => epics.some((e) => e.areaId === a.id));
  return { summary, entries, areas, functionalities, epics, stats, analysed: targets.length, reopened: [...reopened] };
}
