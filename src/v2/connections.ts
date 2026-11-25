// How the pieces of a breakdown hang together, read from the code:
//  - two functionalities are connected when their slices share classes
//    (a facade, a service, a DAO, a JSP tag, a model…)
//  - a functionality uses another when its slice reaches the other's entry
//    point (a page posting to an endpoint, a listener starting a process)
//  - epics inherit both from their functionalities, which gives an order to
//    build them in: what others depend on, and what shares most, comes first.
import { unitResolver } from "./blueprint";
import type { Inventory } from "./inventory/types";
import type { Project } from "./project";
import { allSlices } from "./slices";

export interface Link {
  a: string;
  b: string;
  /** Names of the classes both use (at most 8), and how many there are in all. */
  shared: string[];
  sharedCount: number;
  /** a's code reaches one of b's entry points, so b comes first. */
  aUsesB?: boolean;
  /** b's code reaches one of a's entry points. */
  bUsesA?: boolean;
}

export interface Connections {
  functionalities: Link[];
  epics: Link[];
  /** Epic ids in a suggested build order. */
  order: string[];
}

const MAX_PER_FUNCTIONALITY = 8;
const PAGES = new Set(["jsp-page", "jsp-tag", "cms-page", "cms-template", "cms-component"]);

export function connections(p: Project, inv: Inventory): Connections {
  const slices = allSlices(inv);
  const unitOf = unitResolver(inv);
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const owner = new Map<string, string>(); // entry point → functionality
  for (const f of p.functionalities) for (const id of f.entryIds) owner.set(id, f.id);

  // What each functionality's code touches, at class level, and whose entry points it reaches.
  const units = new Map<string, Set<string>>();
  const uses = new Map<string, Set<string>>();
  for (const f of p.functionalities) {
    const u = new Set<string>();
    const reach = new Set<string>();
    for (const entry of f.entryIds) {
      for (const step of slices.get(entry)?.steps ?? []) {
        if (step.entry && step.id !== entry) {
          // A page linking or posting to another page is navigation, not something to build first.
          const fromPage = step.via === "http" && PAGES.has(byId.get(step.from ?? "")?.kind ?? "");
          const other = owner.get(step.id);
          if (other && other !== f.id && !fromPage) reach.add(other);
          continue;
        }
        const unit = unitOf(step.id);
        if (unit) u.add(unit);
      }
    }
    units.set(f.id, u);
    uses.set(f.id, reach);
  }

  // A class nearly everything touches (a base controller, the page layout) connects nothing.
  const usage = new Map<string, string[]>();
  for (const [fid, u] of units) for (const unit of u) usage.set(unit, [...(usage.get(unit) ?? []), fid]);
  const ubiquitous = Math.max(4, Math.ceil(p.functionalities.length * 0.4));

  const name = (unit: string) => byId.get(unit)?.name ?? unit;
  type Pair = { a: string; b: string; units: Set<string>; aUsesB?: boolean; bUsesA?: boolean };
  const toLink = (x: Pair): Link => ({ a: x.a, b: x.b, shared: [...x.units].slice(0, 8).map(name), sharedCount: x.units.size, ...(x.aUsesB ? { aUsesB: true } : {}), ...(x.bUsesA ? { bUsesA: true } : {}) });
  const pairOf = (map: Map<string, Pair>, a: string, b: string) => {
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}`;
    let l = map.get(key);
    if (!l) map.set(key, (l = { a: x, b: y, units: new Set() }));
    return l;
  };
  const mark = (l: Pair, from: string) => (l.a === from ? (l.aUsesB = true) : (l.bUsesA = true));

  const pairs = new Map<string, Pair>();
  for (const [unit, fids] of usage) {
    if (fids.length < 2 || fids.length > ubiquitous) continue;
    for (let i = 0; i < fids.length; i++) for (let j = i + 1; j < fids.length; j++) pairOf(pairs, fids[i], fids[j]).units.add(unit);
  }
  for (const [fid, reach] of uses) for (const other of reach) mark(pairOf(pairs, fid, other), fid);

  // Keep each functionality's strongest connections.
  const ranked = [...pairs.values()].map(toLink).sort((x, y) => strength(y) - strength(x));
  const count = new Map<string, number>();
  const functionalities = ranked.filter((l) => {
    if ((count.get(l.a) ?? 0) >= MAX_PER_FUNCTIONALITY && (count.get(l.b) ?? 0) >= MAX_PER_FUNCTIONALITY) return false;
    count.set(l.a, (count.get(l.a) ?? 0) + 1);
    count.set(l.b, (count.get(l.b) ?? 0) + 1);
    return true;
  });

  // Epics: roll the functionality links up.
  const epicOf = new Map<string, string>();
  for (const e of p.epics) for (const fid of e.functionalityIds) epicOf.set(fid, e.id);
  const epicPairs = new Map<string, Pair>();
  for (const l of pairs.values()) {
    const ea = epicOf.get(l.a);
    const eb = epicOf.get(l.b);
    if (!ea || !eb || ea === eb) continue;
    const e = pairOf(epicPairs, ea, eb);
    for (const u of l.units) e.units.add(u);
    if (l.aUsesB) mark(e, ea);
    if (l.bUsesA) mark(e, eb);
  }
  const epics = [...epicPairs.values()].map(toLink);

  return { functionalities, epics, order: buildOrder(p, epics) };
}

const strength = (l: Link) => l.sharedCount + (l.aUsesB || l.bUsesA ? 5 : 0);

/**
 * A suggested order: an epic whose functionality others call comes before them;
 * among the rest, the one sharing the most code with what's still to build goes
 * first (it lays the foundation). Cycles are broken the same way.
 */
function buildOrder(p: Project, links: Link[]): string[] {
  const before = new Map<string, Set<string>>(p.epics.map((e) => [e.id, new Set()]));
  for (const l of links) {
    if (l.aUsesB) before.get(l.a)?.add(l.b);
    if (l.bUsesA) before.get(l.b)?.add(l.a);
  }
  const left = new Set(p.epics.map((e) => e.id));
  const order: string[] = [];
  const sharedWithLeft = (id: string) => links.reduce((n, l) => n + ((l.a === id && left.has(l.b)) || (l.b === id && left.has(l.a)) ? l.sharedCount : 0), 0);
  const name = new Map(p.epics.map((e) => [e.id, e.name]));
  while (left.size) {
    const ready = [...left].filter((id) => [...before.get(id)!].every((d) => !left.has(d)));
    const pool = ready.length ? ready : [...left];
    pool.sort((x, y) => sharedWithLeft(y) - sharedWithLeft(x) || name.get(x)!.localeCompare(name.get(y)!));
    order.push(pool[0]);
    left.delete(pool[0]);
  }
  return order;
}
