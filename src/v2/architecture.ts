// The architecture: the inventory zoomed out to modules and the systems they
// talk to. It is built from the code alone, with no model involved:
//  - a box per build module (SAP extension, Maven/Gradle module, npm package),
//    or per feature package when the repository is one module;
//  - an arrow between two modules only where code in one links to code in the
//    other, cited with the link's file and line;
//  - a database, search index, queue or API only where detectSystems found a
//    line that proves the code talks to it.
// So it can't disagree with the blueprint, and nothing appears without proof.
import type { CartographEdge, CartographGraph, CartographNode, EdgeKind, NodeKind, RepoRef } from "../shared/graph";
import type { Inventory, InventoryElement, InventoryModule, LinkKind } from "./inventory/types";
import type { InventorySystem, SystemKind } from "./inventory/systems";

const WEB = new Set(["controller", "cms-controller", "endpoint"]);
const VIEW = new Set(["jsp-page", "jsp-tag", "cms-page", "cms-template", "cms-slot", "cms-component", "component", "route", "hook"]);
const WORK = new Set(["job", "cronjob", "business-process", "process-action", "event-listener"]);
const DATA = new Set(["item-type", "model", "dao"]);
/** Elements that are bookkeeping, not code a module is made of. */
const NOT_COUNTED = new Set(["method", "endpoint", "extension", "config", "bean"]);

const KIND_LABEL: Partial<Record<InventoryElement["kind"], [string, string]>> = {
  controller: ["controller", "controllers"], "cms-controller": ["CMS controller", "CMS controllers"], facade: ["facade", "facades"],
  service: ["service", "services"], dao: ["DAO", "DAOs"], populator: ["populator", "populators"], converter: ["converter", "converters"],
  job: ["job", "jobs"], cronjob: ["cronjob", "cronjobs"], "business-process": ["business process", "business processes"],
  "process-action": ["process action", "process actions"], "event-listener": ["event listener", "event listeners"],
  "item-type": ["item type", "item types"], model: ["model", "models"], "jsp-page": ["page", "pages"], "jsp-tag": ["tag", "tags"],
  "cms-page": ["CMS page", "CMS pages"], "cms-component": ["CMS component", "CMS components"], "cms-template": ["CMS template", "CMS templates"],
  "cms-slot": ["CMS slot", "CMS slots"], component: ["component", "components"], route: ["route", "routes"], hook: ["hook", "hooks"],
  store: ["store", "stores"], function: ["function", "functions"], "api-call": ["API call", "API calls"], interceptor: ["interceptor", "interceptors"], class: ["class", "classes"],
};

const SYSTEM_NODE: Record<SystemKind, { node: NodeKind; edge: EdgeKind; verb: string }> = {
  database: { node: "database", edge: "sql", verb: "reads and writes" },
  search: { node: "external", edge: "sdk", verb: "searches" },
  cache: { node: "cache", edge: "cache", verb: "caches in" },
  queue: { node: "queue", edge: "publish", verb: "sends messages through" },
  storage: { node: "storage", edge: "sdk", verb: "stores files in" },
  email: { node: "external", edge: "sdk", verb: "sends email through" },
  external: { node: "external", edge: "http", verb: "calls" },
};

const MAX_FEATURES = 14;
const MAX_EVIDENCE = 6;

export interface Architecture {
  graph: CartographGraph;
  /** How the boxes were chosen. */
  grouping: "modules" | "features" | "single";
  /** The scan predates module and system detection; a rescan fills them in. */
  stale: boolean;
}

export function buildArchitecture(inv: Inventory, repo: RepoRef): Architecture {
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const counted = inv.elements.filter((e) => !NOT_COUNTED.has(e.kind));
  const { groupOf, grouping, modules } = groupElements(inv, counted);
  const groupId = (g: string) => `mod:${g}`;

  // ------------------------------------------------------------ module boxes
  const members = new Map<string, InventoryElement[]>();
  for (const el of counted) {
    const g = groupOf(el);
    if (!g) continue;
    const list = members.get(g) ?? [];
    list.push(el);
    members.set(g, list);
  }
  const nodes: CartographNode[] = [];
  const nodeIds = new Set<string>();
  for (const [g, els] of [...members].sort((a, b) => b[1].length - a[1].length)) {
    const mod = modules.get(g);
    const kinds = new Map<string, number>();
    for (const el of els) kinds.set(el.kind, (kinds.get(el.kind) ?? 0) + 1);
    const n = (set: Set<string>) => els.filter((e) => set.has(e.kind)).length;
    const kind: NodeKind = n(VIEW) > 0 && n(VIEW) + n(WEB) >= els.length / 3 ? "frontend" : n(WEB) > 0 ? "api" : n(WORK) >= els.length / 2 ? "worker" : "service";
    const counts = [...kinds].sort((a, b) => b[1] - a[1]).filter(([k]) => KIND_LABEL[k as InventoryElement["kind"]])
      .map(([k, c]) => `${c} ${KIND_LABEL[k as InventoryElement["kind"]]![c === 1 ? 0 : 1]}`);
    const entries = inv.entryPoints.map((id) => byId.get(id)!).filter((e) => e && groupOf(e) === g);
    const http = entries.map((e) => (e.meta?.http as string[] | undefined)?.[0] ?? (e.meta?.path as string | undefined)).filter(Boolean) as string[];
    const what = mod ? `${MODULE_LABEL[mod.kind]} ${mod.name}` : grouping === "features" ? `The ${g} part of the code` : "The application";
    const id = groupId(g);
    nodeIds.add(id);
    nodes.push({
      id,
      kind,
      label: prettyName(mod?.name ?? g),
      summary: `${what}: ${counts.slice(0, 4).join(", ") || `${els.length} elements`}.${entries.length ? ` ${entries.length} entry point${entries.length === 1 ? "" : "s"}.` : ""}`,
      tech: techOf(els),
      files: [...(mod && mod.kind !== "folder" ? [{ path: mod.file, line: 1 }] : []), ...els.filter((e) => !DATA.has(e.kind) || e.kind === "dao").slice(0, 6).map((e) => ({ path: e.file, line: e.line }))],
      details: [...http.slice(0, 8), ...counts],
    });
  }

  // ------------------------------------------------------------ module → module, from the code's own links
  const edges: CartographEdge[] = [];
  const between = new Map<string, { from: string; to: string; kinds: Map<LinkKind, number>; evidence: CartographEdge["evidence"] }>();
  for (const l of inv.links) {
    if (l.kind === "contains") continue;
    const a = byId.get(l.from);
    const b = byId.get(l.to);
    if (!a || !b) continue;
    const ga = groupOf(owner(a, byId));
    const gb = groupOf(owner(b, byId));
    if (!ga || !gb || ga === gb) continue;
    const key = `${ga}>${gb}`;
    const e = between.get(key) ?? { from: groupId(ga), to: groupId(gb), kinds: new Map<LinkKind, number>(), evidence: [] as CartographEdge["evidence"] };
    e.kinds.set(l.kind, (e.kinds.get(l.kind) ?? 0) + 1);
    // Spread the citations over kinds of link before repeating one kind.
    const sameKind = e.evidence.filter((ev) => ev.snippet.includes(` ${l.kind} `)).length;
    if (e.evidence.length < MAX_EVIDENCE && sameKind < 2) e.evidence.push({ path: l.file, line: l.line, snippet: `${shortName(owner(a, byId))} ${l.kind} ${shortName(b)}` });
    between.set(key, e);
  }
  for (const [key, e] of between) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || !e.evidence.length) continue;
    const parts = [...e.kinds].sort((x, y) => y[1] - x[1]).map(([k, c]) => (c > 1 ? `${k} ×${c}` : k));
    // CMS content in ImpEx pointing at views and controllers is data wiring, not code depending on code.
    const content = e.evidence.every((ev) => /\.impex$/i.test(ev.path));
    edges.push({ id: `dep:${key}`, from: e.from, to: e.to, kind: "call", label: `${content ? "CMS content: " : ""}${parts.join(", ")}`, evidence: e.evidence });
  }

  // ------------------------------------------------------------ who starts things: users and the scheduler
  // An endpoint the repository's own front end calls is reached through that front end, not opened by users.
  const calledInRepo = new Set(inv.links.filter((l) => l.kind === "http").map((l) => l.to));
  const entryEls = inv.entryPoints.map((id) => byId.get(id)!).filter((e) => e && !calledInRepo.has(e.id));
  const triggers: { id: string; label: string; summary: string; match: (e: InventoryElement) => boolean; kind: EdgeKind; verb: string }[] = [
    { id: "client:users", label: "Users (browser)", summary: "People using the application through its pages and HTTP endpoints.", match: (e) => e.kind === "endpoint" || e.kind === "route", kind: "http", verb: "open" },
    { id: "client:scheduler", label: "Scheduler", summary: "Cronjobs and scheduled tasks that start work on a timer.", match: (e) => e.kind === "cronjob", kind: "call", verb: "runs" },
  ];
  for (const t of triggers) {
    const hits = entryEls.filter(t.match);
    if (!hits.length) continue;
    const perGroup = new Map<string, InventoryElement[]>();
    for (const e of hits) {
      const g = groupOf(owner(e, byId)) ?? groupOf(e);
      if (!g || !nodeIds.has(groupId(g))) continue;
      perGroup.set(g, [...(perGroup.get(g) ?? []), e]);
    }
    if (!perGroup.size) continue;
    nodes.push({ id: t.id, kind: "client", label: t.label, summary: t.summary, files: [], details: [] });
    for (const [g, els] of perGroup) {
      edges.push({
        id: `${t.id}>${g}`, from: t.id, to: groupId(g), kind: t.kind, label: `${t.verb} ${els.length} entry point${els.length === 1 ? "" : "s"}`,
        evidence: els.slice(0, MAX_EVIDENCE).map((e) => ({ path: e.file, line: e.line, snippet: (e.meta?.http as string[] | undefined)?.[0] ?? (e.meta?.schedule ? `${e.name} · ${String(e.meta.schedule)}` : e.name) })),
      });
    }
  }

  // ------------------------------------------------------------ systems, only with proof
  for (const s of inv.systems ?? []) {
    const shape = SYSTEM_NODE[s.kind];
    const perGroup = new Map<string, InventorySystem["evidence"]>();
    for (const ev of s.evidence) {
      const el = ev.by ? byId.get(ev.by) : undefined;
      const g = (el && groupOf(owner(el, byId))) ?? groupOfPath(ev.file);
      if (!g || !nodeIds.has(groupId(g))) continue;
      perGroup.set(g, [...(perGroup.get(g) ?? []), ev]);
    }
    const where = (e: InventorySystem["evidence"][number]) => `${e.file.split("/").pop()}:${e.line}`;
    nodes.push({
      id: s.id, kind: shape.node, label: s.name, tech: s.tech.join(", ") || undefined,
      // Set up in shared config with no code here calling it: shown, cited, but with no arrow drawn on a guess.
      summary: perGroup.size
        ? `Found in the code: ${s.count ?? s.evidence.length} place${(s.count ?? s.evidence.length) === 1 ? "" : "s"} in ${perGroup.size} module${perGroup.size === 1 ? "" : "s"} talk to it.`
        : `Set up in configuration (${s.evidence.slice(0, 2).map(where).join(", ")}); no code in this repository calls it directly.`,
      files: s.evidence.slice(0, 6).map((e) => ({ path: e.file, line: e.line })), details: s.tech,
    });
    for (const [g, evs] of perGroup) {
      edges.push({ id: `${groupId(g)}>${s.id}`, from: groupId(g), to: s.id, kind: shape.edge, label: shape.verb, evidence: evs.slice(0, MAX_EVIDENCE).map((e) => ({ path: e.file, line: e.line, snippet: e.snippet })) });
    }
  }

  function groupOfPath(file: string): string | undefined {
    if (grouping !== "modules") return grouping === "single" ? [...members.keys()][0] : undefined;
    let best: InventoryModule | undefined;
    for (const m of modules.values()) if (under(file, m.dir) && (!best || m.dir.length > best.dir.length)) best = m;
    return best ? keyOf(best) : undefined;
  }

  const moduleCount = nodes.filter((n) => n.id.startsWith("mod:")).length;
  const systemCount = nodes.filter((n) => n.id.startsWith("sys:")).length;
  return {
    grouping,
    stale: !inv.systems || !inv.modules,
    graph: {
      version: 1,
      repo,
      sha: inv.sha,
      generatedAt: inv.generatedAt,
      mode: "full",
      stack: inv.stack,
      summary: `${moduleCount} ${grouping === "modules" ? "module" : grouping === "features" ? "feature area" : "application"}${moduleCount === 1 ? "" : "s"} and ${systemCount} outside system${systemCount === 1 ? "" : "s"}, read from the code.`,
      nodes,
      edges,
      flows: [],
      stats: { files: inv.stats.files, tokens: 0, edgesProposed: edges.length, edgesVerified: edges.length, edgesDropped: 0, nodesDropped: 0, model: "none (read from the code)", durationMs: 0, agents: [] },
    },
  };
}

const MODULE_LABEL: Record<InventoryModule["kind"], string> = { "sap-extension": "SAP extension", maven: "Maven module", gradle: "Gradle module", npm: "Package", folder: "Folder" };

const under = (file: string, dir: string) => dir === "" || file.startsWith(`${dir}/`);
const keyOf = (m: InventoryModule) => m.dir || "(root)";

/** Methods and endpoints belong to their class; a bean to its class. */
function owner(el: InventoryElement, byId: Map<string, InventoryElement>): InventoryElement {
  let cur = el;
  for (let i = 0; i < 4 && cur.parent && (cur.kind === "method" || cur.kind === "endpoint"); i++) cur = byId.get(cur.parent) ?? cur;
  return cur;
}

/**
 * Which box each element goes in. Build modules when there are two or more with
 * code in them; otherwise feature packages (Java packages under the common root,
 * or folders under src/features…); otherwise one box for the whole application.
 */
function groupElements(inv: Inventory, counted: InventoryElement[]): { groupOf: (el: InventoryElement) => string | undefined; grouping: Architecture["grouping"]; modules: Map<string, InventoryModule> } {
  const all = inv.modules ?? [];
  const folders = new Map<string, InventoryModule>();
  const deepest = (file: string) => {
    let best: InventoryModule | undefined;
    for (const m of all) if (under(file, m.dir) && (!best || m.dir.length > best.dir.length)) best = m;
    if (best || !all.length) return best;
    // Code outside every build module (a backend with no build file of its own) is its own box, not part of a neighbour.
    const top = file.includes("/") ? file.split("/")[0] : "";
    let f = folders.get(top);
    if (!f) {
      f = { dir: top, name: top || "root", kind: "folder", file: top ? `${top}/` : file };
      folders.set(top, f);
    }
    return f;
  };
  const used = new Map<string, InventoryModule>();
  for (const el of counted) {
    const m = deepest(el.file);
    if (m) used.set(keyOf(m), m);
  }
  if (used.size >= 2) {
    return { grouping: "modules", modules: used, groupOf: (el) => { const m = deepest(el.file); return m ? keyOf(m) : undefined; } };
  }

  // One module: split by feature.
  const feature = new Map<string, string>();
  const javaPkgs = counted.map((e) => e.meta?.package).filter((p): p is string => typeof p === "string" && p.length > 0);
  if (javaPkgs.length) {
    const root = commonPrefix(javaPkgs.map((p) => p.split(".")));
    for (const el of counted) {
      const p = el.meta?.package;
      if (typeof p === "string" && p) feature.set(el.id, p.split(".")[root.length] ?? "app");
    }
  } else {
    const dirs = counted.map((e) => e.file.split("/").slice(0, -1));
    const root = commonPrefix(dirs);
    for (const el of counted) {
      const rest = el.file.split("/").slice(root.length, -1);
      if (!rest.length) continue;
      const seg = /^(features|modules|domains|packages|apps|services)$/i.test(rest[0]) && rest[1] ? rest[1] : rest[0];
      feature.set(el.id, seg);
    }
  }
  // Pages, templates and other files without a package join the feature of the code that links to them most.
  const neighbours = new Map<string, string[]>();
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  for (const l of inv.links) {
    if (l.kind === "contains") continue;
    const a = byId.get(l.from);
    const b = byId.get(l.to);
    if (!a || !b) continue;
    const oa = owner(a, byId).id;
    const ob = owner(b, byId).id;
    neighbours.set(oa, [...(neighbours.get(oa) ?? []), ob]);
    neighbours.set(ob, [...(neighbours.get(ob) ?? []), oa]);
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const el of counted) {
      if (feature.has(el.id)) continue;
      const votes = new Map<string, number>();
      for (const n of neighbours.get(el.id) ?? []) {
        const f = feature.get(n);
        if (f) votes.set(f, (votes.get(f) ?? 0) + 1);
      }
      const best = [...votes].sort((a, b) => b[1] - a[1])[0];
      if (best) feature.set(el.id, best[0]);
    }
  }
  const sizes = new Map<string, number>();
  for (const f of feature.values()) sizes.set(f, (sizes.get(f) ?? 0) + 1);
  if (sizes.size < 2) {
    const name = [...used.values()][0]?.name ?? inv.repo.split("/").pop() ?? "app";
    return { grouping: "single", modules: used, groupOf: () => name };
  }
  // Keep the biggest features; the long tail goes into "other".
  const keep = new Set([...sizes].sort((a, b) => b[1] - a[1]).slice(0, MAX_FEATURES).map(([f]) => f));
  return {
    grouping: "features",
    modules: new Map(),
    groupOf: (el) => {
      const f = feature.get(el.id) ?? feature.get(el.parent ?? "");
      return f ? (keep.has(f) ? f : "other") : "other";
    },
  };
}

function commonPrefix(parts: string[][]): string[] {
  if (!parts.length) return [];
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const seg = parts[0][i];
    if (seg === undefined || parts.some((p) => p[i] !== seg)) break;
    // Keep at least one segment to group by.
    if (parts.every((p) => p.length <= i + 1)) break;
    out.push(seg);
  }
  return out;
}

function techOf(els: InventoryElement[]): string | undefined {
  const t: string[] = [];
  const has = (re: RegExp) => els.some((e) => re.test(e.file));
  if (has(/\.java$/)) t.push("Java");
  if (els.some((e) => e.kind === "bean") || has(/-spring\.xml$|applicationContext.*\.xml$/)) t.push("Spring");
  if (has(/\.jspf?$|\.tagx?$/)) t.push("JSP");
  if (has(/\/templates\/.+\.html$/)) t.push("Thymeleaf");
  if (has(/\.impex$/)) t.push("ImpEx");
  if (has(/-items\.xml$/)) t.push("items.xml");
  if (has(/\.tsx?$/)) t.push("TypeScript");
  else if (has(/\.jsx?$/)) t.push("JavaScript");
  if (els.some((e) => e.kind === "component" || e.kind === "hook")) t.push("React");
  return t.slice(0, 4).join(", ") || undefined;
}

function prettyName(s: string): string {
  if (s === "(root)") return "Application";
  return s.replace(/^@[^/]+\//, "");
}

function shortName(el: InventoryElement): string {
  return el.kind === "jsp-page" || el.kind === "jsp-tag" ? el.file.split("/").slice(-2).join("/") : el.name;
}
