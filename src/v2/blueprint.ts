// The blueprint: the inventory drawn as a picture, before any agent runs.
// Methods roll up into their class, beans into the class they define, so a
// box is a controller, facade, service, DAO, JSP, CMS item or React piece,
// and an arrow is "calls / renders / places / uses …" between them. Lanes run
// in the order a request flows: triggers → web → views → logic → services → data.
import type { Inventory, InventoryElement, LinkKind } from "./inventory/types";
import { allSlices } from "./slices";

export const LANES = ["Triggers", "Web", "Views", "Logic", "Services", "Data"] as const;

const LANE_OF: Partial<Record<InventoryElement["kind"], number>> = {
  cronjob: 0, "business-process": 0, route: 0, "event-listener": 0,
  controller: 1, "cms-controller": 1, interceptor: 1, endpoint: 1,
  "jsp-page": 2, "jsp-tag": 2, "cms-page": 2, "cms-template": 2, "cms-slot": 2, "cms-component": 2, component: 2,
  facade: 3, converter: 3, populator: 3, "process-action": 3, job: 3, hook: 3, store: 3, function: 3, class: 3, bean: 3,
  service: 4,
  dao: 5, model: 5, "item-type": 5, "api-call": 5,
};

/** Links that are structure, not flow. */
const SKIP: Set<LinkKind> = new Set(["contains", "defines", "implements", "extends", "requires"]);

export interface BlueprintNode {
  id: string;
  kind: string;
  name: string;
  lane: number;
  file: string;
  line: number;
  /** Entry points inside this box (a controller's endpoints). */
  entries: { id: string; name: string; http?: string }[];
  degree: number;
  /** A fragment or tag many pages include; those arrows are left out of the overview. */
  sharedBy?: number;
}

export interface BlueprintEdge {
  id: string;
  from: string;
  to: string;
  kinds: LinkKind[];
  count: number;
}

export interface Blueprint {
  nodes: BlueprintNode[];
  edges: BlueprintEdge[];
  lanes: readonly string[];
  /** Boxes left out to keep the picture readable. */
  hidden: number;
  total: number;
}

/**
 * The box an element belongs to: methods roll up into their class, beans into
 * the class they define; interfaces, config and extensions aren't boxes.
 */
export function unitResolver(inv: Inventory): (id: string) => string | undefined {
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const beanClass = new Map<string, string>();
  for (const l of inv.links) if (l.kind === "defines" && l.from.startsWith("bean:")) beanClass.set(l.from, l.to);
  const implemented = new Set(inv.links.filter((l) => l.kind === "implements").map((l) => l.to));
  return (id) => {
    let el = byId.get(id);
    if (!el) return undefined;
    if (el.kind === "bean") {
      const cls = beanClass.get(el.id);
      if (cls) el = byId.get(cls) ?? el;
    }
    if ((el.kind === "method" || el.kind === "endpoint") && el.parent) el = byId.get(el.parent) ?? el;
    if (el.kind === "interface" || implemented.has(el.id) || el.kind === "config" || el.kind === "extension") return undefined;
    // A bean with no class of its own (a converter declared in XML) is still a box.
    return LANE_OF[el.kind] !== undefined ? el.id : undefined;
  };
}

export function buildBlueprint(inv: Inventory, opts: { focus?: string[]; limit?: number } = {}): Blueprint {
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const unitOf = unitResolver(inv);

  // Which elements to draw: everything, or what the focused entry points reach.
  let keep: Set<string> | undefined;
  if (opts.focus?.length) {
    keep = new Set();
    const slices = allSlices(inv);
    for (const f of opts.focus) {
      const s = slices.get(f);
      for (const step of s?.steps ?? []) keep.add(step.id);
      keep.add(f);
    }
  }

  const nodes = new Map<string, BlueprintNode>();
  const add = (unit: string) => {
    let n = nodes.get(unit);
    if (!n) {
      const el = byId.get(unit)!;
      n = { id: unit, kind: el.kind, name: displayName(el), lane: LANE_OF[el.kind]!, file: el.file, line: el.line, entries: [], degree: 0 };
      nodes.set(unit, n);
    }
    return n;
  };
  const entrySet = new Set(inv.entryPoints);
  for (const el of inv.elements) {
    if (keep && !keep.has(el.id)) continue;
    const u = unitOf(el.id);
    if (!u) continue;
    const n = add(u);
    if (entrySet.has(el.id) && el.id !== u) n.entries.push({ id: el.id, name: el.name.split(".").pop() ?? el.name, http: (el.meta?.http as string[] | undefined)?.[0] });
  }

  const edges = new Map<string, BlueprintEdge>();
  for (const l of inv.links) {
    if (SKIP.has(l.kind)) continue;
    if (keep && (!keep.has(l.from) || !keep.has(l.to))) continue;
    const a = unitOf(l.from);
    const b = unitOf(l.to);
    if (!a || !b || a === b || !nodes.has(a) || !nodes.has(b)) continue;
    const key = `${a}>${b}`;
    const e = edges.get(key) ?? { id: key, from: a, to: b, kinds: [], count: 0 };
    if (!e.kinds.includes(l.kind)) e.kinds.push(l.kind);
    e.count++;
    edges.set(key, e);
  }
  if (!keep) {
    // The overview is about flow. Two kinds of arrows drown it out:
    //  - code reading entity fields (controller → Owner model): every class touches the models
    //  - one layout fragment or tag included by every page
    const DATA = new Set(["model", "item-type"]);
    const READERS = new Set(["dao", "service", "populator", "converter"]);
    const includes = new Map<string, number>();
    for (const e of edges.values()) if (e.kinds.every((k) => k === "includes")) includes.set(e.to, (includes.get(e.to) ?? 0) + 1);
    for (const [key, e] of edges) {
      const to = nodes.get(e.to)!;
      const from = nodes.get(e.from)!;
      if (DATA.has(to.kind) && !READERS.has(from.kind) && !DATA.has(from.kind) && e.kinds.every((k) => k === "calls" || k === "injects" || k === "uses")) edges.delete(key);
      else if ((includes.get(e.to) ?? 0) >= 4 && e.kinds.every((k) => k === "includes")) {
        to.sharedBy = includes.get(e.to);
        edges.delete(key);
      }
    }
  }
  for (const e of edges.values()) {
    nodes.get(e.from)!.degree++;
    nodes.get(e.to)!.degree++;
  }

  // Big codebases: keep the best-connected boxes (entry points first) so it stays readable.
  const limit = opts.limit ?? 160;
  let list = [...nodes.values()];
  const total = list.length;
  if (list.length > limit) {
    list = list.sort((x, y) => y.entries.length - x.entries.length || y.degree - x.degree).slice(0, limit);
  }
  const shown = new Set(list.map((n) => n.id));
  // Lone boxes say little in the overview; in a focused flow every box counts.
  if (!keep && list.length > 40) for (const n of list) if (n.degree === 0 && !n.entries.length) shown.delete(n.id);
  return {
    nodes: list.filter((n) => shown.has(n.id)),
    edges: [...edges.values()].filter((e) => shown.has(e.from) && shown.has(e.to)),
    lanes: LANES,
    hidden: total - shown.size,
    total,
  };
}

function displayName(el: InventoryElement): string {
  if (el.kind === "jsp-page" || el.kind === "jsp-tag") return el.file.split("/").slice(-2).join("/");
  return el.name;
}
