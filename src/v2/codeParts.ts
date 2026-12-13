// Parts of the code: the entry points grouped by where they live, so a large
// application can be mapped one part at a time. Read from the code's own layout
// (Java packages, else folders, else URLs), no agent involved, so it is there the
// moment a scan ends.
import { humanize } from "./inventory/lex";
import type { Inventory, InventoryElement } from "./inventory/types";

export interface CodePart {
  id: string;
  label: string;
  entryIds: string[];
}

/** Path segments that say how code is organised, not what it does. */
const GENERIC = new Set([
  "src", "main", "java", "kotlin", "resources", "webapp", "web", "www", "app", "apps", "lib", "libs", "pkg", "internal", "core",
  "controller", "controllers", "ctrl", "rest", "api", "apis", "resource", "resources", "endpoint", "endpoints", "handler", "handlers",
  "impl", "pages", "page", "views", "view", "routes", "route", "router", "components", "component", "features", "modules", "module",
  "listener", "listeners", "event", "events", "job", "jobs", "cron", "scheduler", "server", "client", "ui", "frontend", "backend",
  "public", "private", "secure", "common", "shared", "base", "default", "html", "jsp",
]);
const meaningful = (s: string) => !!s && !GENERIC.has(s.toLowerCase()) && !/^v\d+$/i.test(s) && !/^\W|[{}:*$]/.test(s);

/** At most this many parts; a part bigger than TARGET is split; one smaller than MIN_ENTRIES joins its siblings. */
const MAX_PARTS = 40;
const TARGET = 40;
const MIN_ENTRIES = 3;

const cache = new WeakMap<Inventory, CodePart[]>();

/** Computed once per inventory (inventories are never mutated). */
export function codeParts(inv: Inventory): CodePart[] {
  let parts = cache.get(inv);
  if (!parts) cache.set(inv, (parts = computeParts(inv)));
  return parts;
}

function computeParts(inv: Inventory): CodePart[] {
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const entries = inv.entryPoints.map((id) => byId.get(id)).filter((e): e is InventoryElement => !!e);
  if (entries.length < 2) return [];

  // Java: the package after what every entry point's package shares.
  const pkgOf = (e: InventoryElement) => {
    const owner = e.parent ? byId.get(e.parent) : e;
    return (owner?.meta?.package as string | undefined) ?? (e.meta?.package as string | undefined);
  };
  const pkgs = entries.map(pkgOf).filter((p): p is string => !!p).map((p) => p.split("."));
  let common = 0;
  if (pkgs.length) {
    const first = pkgs[0];
    while (common < first.length && pkgs.every((p) => p[common] === first[common])) common++;
  }
  // Everything else: the folder, after what every entry point's folder shares.
  const dirs = entries.map((e) => e.file.split("/").slice(0, -1));
  const dirOf = new Map(entries.map((e, i) => [e.id, dirs[i]]));
  let commonDir = 0;
  while (commonDir < dirs[0].length && dirs.every((d) => d[commonDir] === dirs[0][commonDir])) commonDir++;

  const pathOf = (e: InventoryElement): string[] => {
    const pkg = pkgOf(e);
    let segs = pkg ? pkg.split(".").slice(common).filter(meaningful) : dirOf.get(e.id)!.slice(commonDir).filter(meaningful);
    if (!segs.length) {
      const http = (e.meta?.http as string[] | undefined)?.[0]?.split(" ")[1] ?? (e.meta?.path as string | undefined);
      segs = (http ?? "").split("/").map((s) => s.replace(/\.\w+$/, "")).filter(meaningful);
    }
    return segs;
  };
  const paths = new Map(entries.map((e) => [e.id, pathOf(e)]));

  // Split the biggest part by its next segment (store → store/order, store/customer…) until
  // parts are small enough to draw, or there would be too many to choose from.
  let parts: { key: string[]; ids: string[] }[] = [{ key: [], ids: entries.map((e) => e.id) }];
  for (;;) {
    const big = parts.filter((p) => p.ids.length > TARGET).sort((x, y) => y.ids.length - x.ids.length);
    let split = false;
    for (const part of big) {
      const depth = part.key.length;
      const children = new Map<string, string[]>();
      for (const id of part.ids) {
        const seg = paths.get(id)![depth] ?? "";
        children.set(seg, [...(children.get(seg) ?? []), id]);
      }
      if (children.size < 2 && !children.has("")) {
        // One child only: go a level deeper without adding a part.
        const [seg] = children.keys();
        part.key = [...part.key, seg];
        split = true;
        break;
      }
      const sizable = [...children].filter(([seg, ids]) => seg && ids.length >= MIN_ENTRIES).length;
      const willAdd = sizable + (sizable < children.size ? 1 : 0);
      if (children.size < 2 || parts.length - 1 + willAdd > MAX_PARTS) continue;
      parts = parts.filter((p) => p !== part);
      const small: string[] = [];
      for (const [seg, ids] of children) {
        if (!seg || ids.length < MIN_ENTRIES) small.push(...ids);
        else parts.push({ key: [...part.key, seg], ids });
      }
      if (small.length) parts.push({ key: [...part.key, "*"], ids: small });
      split = true;
      break;
    }
    if (!split) break;
  }
  if (parts.length < 2) return [];
  // Labels leave out what every part shares ("Shop · Store · Order" → "Store · Order").
  const named = parts.filter((p) => p.key.length && p.key[0] !== "*");
  let shared = 0;
  while (named.length > 1 && named.every((p) => p.key.length > shared + 1 && p.key[shared] === named[0].key[shared])) shared++;
  const used = new Set<string>();
  return parts
    .map((p) => {
      // Leave out the shared prefix, but keep at least one name: [store, *] stays "Store · other".
      const names = p.key.filter((s) => s !== "*");
      const label = names.length ? names.slice(Math.min(shared, names.length - 1)).map(humanize).join(" · ") + (p.key.at(-1) === "*" ? " · other" : "") : "Everything else";
      // Ids keep every segment as written ("~" is the leftovers bucket), and never repeat.
      const base = p.key.map((s) => (s === "*" ? "~" : encodeURIComponent(s))).join("/") || "~";
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}~${n}`;
      used.add(id);
      return { id, label, entryIds: p.ids };
    })
    .sort((a, b) => (a.label === "Everything else" ? 1 : b.label === "Everything else" ? -1 : a.label.localeCompare(b.label)));
}
