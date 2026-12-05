// What a person does in V2: shape the functionalities, epics and areas, approve
// epics, and edit the stories of approved epics. Every change is validated here
// and recorded in the project's history. Approving an epic needs a complete
// breakdown (nothing left unplaced), and changing an approved epic reopens it.
import type { Inventory } from "./inventory/types";
import { type Epic, type Functionality, type Project, type Story, breakdown, epicChanged, log, newId } from "./project";

export class ReviewError extends Error {
  override name = "ReviewError";
}

const need = <T>(value: T | undefined | null, message: string): T => {
  if (value === undefined || value === null) throw new ReviewError(message);
  return value;
};
const text = (v: unknown, field: string, max = 4000): string => {
  if (typeof v !== "string" || !v.trim()) throw new ReviewError(`${field} is required`);
  return v.trim().slice(0, max);
};
const optText = (v: unknown, max = 8000): string | undefined => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
const list = (v: unknown, field: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new ReviewError(`${field} must be a list`);
  return v as string[];
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "area";

export type EditOp =
  // functionalities
  | { op: "edit-functionality"; id: string; name?: string; description?: string }
  | { op: "set-out-of-scope"; id: string; outOfScope: boolean }
  | { op: "merge-functionalities"; ids: string[]; intoId: string }
  | { op: "split-functionality"; id: string; name: string; entryIds: string[] }
  | { op: "new-functionality"; name: string; entryIds: string[] }
  // epics
  | { op: "new-epic"; areaId: string; name: string; description?: string; functionalityIds?: string[] }
  | { op: "edit-epic"; id: string; name?: string; description?: string }
  | { op: "move-functionalities"; ids: string[]; toEpicId: string | null }
  | { op: "merge-epics"; ids: string[]; intoId: string }
  | { op: "move-epic"; id: string; toAreaId: string }
  | { op: "delete-epic"; id: string }
  | { op: "approve-epic"; id: string }
  | { op: "reopen-epic"; id: string }
  // areas
  | { op: "new-area"; name: string; description?: string }
  | { op: "edit-area"; id: string; name?: string; description?: string }
  | { op: "delete-area"; id: string }
  // stories of an approved epic
  | { op: "edit-story"; epicId: string; storyId: string; title?: string; userStory?: string; technical?: string; acceptance?: string[]; size?: "S" | "M" | "L" }
  | { op: "add-story"; epicId: string; title: string; userStory?: string }
  | { op: "delete-story"; epicId: string; storyId: string };

export function applyEdit(p: Project, inv: Inventory, raw: EditOp): string {
  const fn = (id: string): Functionality => need(p.functionalities.find((f) => f.id === id), `no functionality ${id}`);
  const epic = (id: string): Epic => need(p.epics.find((e) => e.id === id), `no epic ${id}`);
  const area = (id: string) => need(p.areas.find((a) => a.id === id), `no area ${id}`);
  const epicOf = (fid: string) => p.epics.find((e) => e.functionalityIds.includes(fid));
  const entries = (v: unknown) => {
    const ids = list(v, "entryIds");
    const known = new Set(inv.entryPoints);
    const bad = ids.filter((id) => !known.has(id));
    if (bad.length) throw new ReviewError(`not entry points of this repository: ${bad.slice(0, 3).join(", ")}`);
    return ids;
  };
  /** Take functionalities out of whatever epic holds them. */
  const detach = (fids: string[], why: string) => {
    for (const e of p.epics) {
      const kept = e.functionalityIds.filter((id) => !fids.includes(id));
      if (kept.length !== e.functionalityIds.length) {
        e.functionalityIds = kept;
        epicChanged(p, e, why);
      }
    }
  };
  let detail: string;
  switch (raw.op) {
    case "edit-functionality": {
      const f = fn(raw.id);
      if (raw.name !== undefined) f.name = text(raw.name, "name", 160);
      if (raw.description !== undefined) f.description = optText(raw.description, 2000) ?? "";
      f.by = "human";
      detail = f.name;
      break;
    }
    case "set-out-of-scope": {
      const f = fn(raw.id);
      const out = !!raw.outOfScope;
      if (out && !f.outOfScope) {
        const home = epicOf(f.id);
        if (home) f.formerEpicId = home.id;
        detach([f.id], `${f.name} is no longer migrated`);
      }
      const back = !out && f.outOfScope ? p.epics.find((e) => e.id === f.formerEpicId) : undefined;
      if (!out) delete f.formerEpicId;
      f.outOfScope = out;
      // Undoing "don't migrate" puts it back in the epic it came from, if that epic still exists.
      if (back && !epicOf(f.id)) {
        back.functionalityIds.push(f.id);
        epicChanged(p, back, `${f.name} is migrated again`);
      }
      detail = `${f.name} ${out ? "not migrated" : `migrated again${back ? ` (back in ${back.name})` : ""}`}`;
      break;
    }
    case "merge-functionalities": {
      const into = fn(raw.intoId);
      const others = list(raw.ids, "ids").filter((id) => id !== into.id).map(fn);
      if (!others.length) throw new ReviewError("pick at least one other functionality to merge");
      for (const o of others) into.entryIds.push(...o.entryIds.filter((id) => !into.entryIds.includes(id)));
      const gone = new Set(others.map((o) => o.id));
      p.functionalities = p.functionalities.filter((f) => !gone.has(f.id));
      detach([...gone], "functionalities were merged");
      const home = epicOf(into.id);
      if (home) epicChanged(p, home, `${into.name} grew`);
      into.by = "human";
      detail = `${others.map((o) => o.name).join(", ")} → ${into.name}`;
      break;
    }
    case "split-functionality": {
      const f = fn(raw.id);
      const ids = entries(raw.entryIds).filter((id) => f.entryIds.includes(id));
      if (!ids.length || ids.length === f.entryIds.length) throw new ReviewError("pick some, but not all, of its entry points to split off");
      const name = text(raw.name, "name", 160);
      f.entryIds = f.entryIds.filter((id) => !ids.includes(id));
      const nf: Functionality = { id: newId("f"), name, description: "", actor: f.actor, entryIds: ids, by: "human" };
      p.functionalities.splice(p.functionalities.indexOf(f) + 1, 0, nf);
      const home = epicOf(f.id);
      if (home) {
        home.functionalityIds.push(nf.id);
        epicChanged(p, home, `${nf.name} split from ${f.name}`);
      }
      detail = `${nf.name} split from ${f.name}`;
      break;
    }
    case "new-functionality": {
      const ids = entries(raw.entryIds);
      if (!ids.length) throw new ReviewError("pick the entry points it covers");
      const name = text(raw.name, "name", 160);
      for (const f of p.functionalities) {
        const kept = f.entryIds.filter((id) => !ids.includes(id));
        if (kept.length !== f.entryIds.length) {
          f.entryIds = kept;
          const home = epicOf(f.id);
          if (home) epicChanged(p, home, `entry points moved out of ${f.name}`);
        }
      }
      const emptied = new Set(p.functionalities.filter((f) => !f.entryIds.length).map((f) => f.id));
      p.functionalities = p.functionalities.filter((f) => !emptied.has(f.id));
      detach([...emptied], "a functionality was emptied");
      const nf: Functionality = { id: newId("f"), name, description: "", actor: p.entries[ids[0]]?.actor ?? "User", entryIds: ids, by: "human" };
      p.functionalities.push(nf);
      detail = nf.name;
      break;
    }
    case "new-epic": {
      const a = area(raw.areaId);
      const fids = raw.functionalityIds ? list(raw.functionalityIds, "functionalityIds").map((id) => fn(id).id) : [];
      const name = text(raw.name, "name", 160);
      detach(fids, "functionalities moved to a new epic");
      const e: Epic = { id: newId("ep"), areaId: a.id, name, description: optText(raw.description, 2000) ?? "", functionalityIds: fids, status: "draft", by: "human", stories: [] };
      p.epics.push(e);
      detail = `${e.name} in ${a.name}`;
      break;
    }
    case "edit-epic": {
      const e = epic(raw.id);
      if (raw.name !== undefined) e.name = text(raw.name, "name", 160);
      if (raw.description !== undefined) e.description = optText(raw.description, 4000) ?? "";
      e.by = "human";
      detail = e.name;
      break;
    }
    case "move-functionalities": {
      const fids = [...new Set(list(raw.ids, "ids").map((id) => fn(id).id))];
      const to = raw.toEpicId ? epic(raw.toEpicId) : undefined;
      detach(fids, to ? `functionalities moved to ${to.name}` : "functionalities taken out");
      for (const id of fids) delete fn(id).formerEpicId;
      if (to) {
        to.functionalityIds.push(...fids);
        epicChanged(p, to, "functionalities added");
      }
      detail = `${fids.length} functionalit${fids.length === 1 ? "y" : "ies"} → ${to?.name ?? "no epic"}`;
      break;
    }
    case "merge-epics": {
      const into = epic(raw.intoId);
      const others = list(raw.ids, "ids").filter((id) => id !== into.id).map(epic);
      if (!others.length) throw new ReviewError("pick at least one other epic to merge");
      for (const o of others) into.functionalityIds.push(...o.functionalityIds);
      const gone = new Set(others.map((o) => o.id));
      p.epics = p.epics.filter((e) => !gone.has(e.id));
      epicChanged(p, into, "epics merged into it");
      into.by = "human";
      detail = `${others.map((o) => o.name).join(", ")} → ${into.name}`;
      break;
    }
    case "move-epic": {
      const e = epic(raw.id);
      e.areaId = area(raw.toAreaId).id;
      detail = `${e.name} → ${area(raw.toAreaId).name}`;
      break;
    }
    case "delete-epic": {
      const e = epic(raw.id);
      p.epics = p.epics.filter((x) => x.id !== e.id);
      detail = `${e.name}; its ${e.functionalityIds.length} functionalities have no epic now`;
      break;
    }
    case "approve-epic": {
      const e = epic(raw.id);
      if (!e.functionalityIds.length) throw new ReviewError("An empty epic can't be approved.");
      const b = breakdown(p, inv);
      if (!b.complete) {
        const why = b.unplacedEntries.length
          ? `${b.unplacedEntries.length} entry point${b.unplacedEntries.length > 1 ? "s are" : " is"} not in a functionality yet`
          : `${b.withoutEpic.length} functionalit${b.withoutEpic.length > 1 ? "ies are" : "y is"} not in an epic yet`;
        throw new ReviewError(`Finish the breakdown first: ${why}. Epics are approved against the complete list of functionalities.`);
      }
      e.status = "approved";
      e.approvedAt = new Date().toISOString();
      detail = e.name;
      break;
    }
    case "reopen-epic": {
      const e = epic(raw.id);
      e.status = "draft";
      e.approvedAt = undefined;
      detail = e.name;
      break;
    }
    case "new-area": {
      const name = text(raw.name, "name", 120);
      let id = slug(name);
      for (let i = 2; p.areas.some((a) => a.id === id); i++) id = `${slug(name)}-${i}`;
      p.areas.push({ id, name, description: optText(raw.description, 1000) ?? "" });
      detail = name;
      break;
    }
    case "edit-area": {
      const a = area(raw.id);
      if (raw.name !== undefined) a.name = text(raw.name, "name", 120);
      if (raw.description !== undefined) a.description = optText(raw.description, 1000) ?? "";
      detail = a.name;
      break;
    }
    case "delete-area": {
      const a = area(raw.id);
      if (p.epics.some((e) => e.areaId === a.id)) throw new ReviewError("Move or delete this area's epics first.");
      p.areas = p.areas.filter((x) => x.id !== a.id);
      detail = a.name;
      break;
    }
    case "edit-story": {
      const e = epic(raw.epicId);
      const s = need(e.stories.find((x) => x.id === raw.storyId), `no story ${raw.storyId}`);
      // Check every field first: a bad one must not leave the story half edited.
      const title = raw.title !== undefined ? text(raw.title, "title", 200) : undefined;
      const acceptance = raw.acceptance !== undefined ? list(raw.acceptance, "acceptance").map((x) => x.trim()).filter(Boolean).slice(0, 20) : undefined;
      if (raw.size !== undefined && !["S", "M", "L"].includes(raw.size)) throw new ReviewError("size must be S, M or L");
      if (title !== undefined) s.title = title;
      if (raw.userStory !== undefined) s.userStory = optText(raw.userStory) ?? "";
      if (raw.technical !== undefined) s.technical = optText(raw.technical, 12000) ?? "";
      if (acceptance !== undefined) s.acceptance = acceptance;
      if (raw.size !== undefined) s.size = raw.size;
      s.by = "human";
      detail = s.title;
      break;
    }
    case "add-story": {
      const e = epic(raw.epicId);
      if (e.status !== "approved") throw new ReviewError("Approve the epic before adding stories.");
      const s: Story = { id: newId("s"), title: text(raw.title, "title", 200), userStory: optText(raw.userStory) ?? "", technical: "", acceptance: [], elements: [], entries: [], dependsOn: [], size: "M", by: "human" };
      e.stories.push(s);
      detail = s.title;
      break;
    }
    case "delete-story": {
      const e = epic(raw.epicId);
      const s = need(e.stories.find((x) => x.id === raw.storyId), `no story ${raw.storyId}`);
      e.stories = e.stories.filter((x) => x.id !== s.id);
      for (const o of e.stories) o.dependsOn = o.dependsOn.filter((d) => d !== s.id);
      detail = s.title;
      break;
    }
    default:
      throw new ReviewError(`unknown operation ${(raw as { op?: string }).op}`);
  }
  log(p, raw.op, detail);
  return detail;
}

// ---------------------------------------------------------------- export

const POINTS = { S: 2, M: 5, L: 8 } as const;

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function storyDescription(story: Story, inv: Inventory | undefined, byId: Map<string, Story>, target: string): string {
  const elements = new Map(inv?.elements.map((e) => [e.id, e]) ?? []);
  const parts = [story.userStory];
  if (story.technical) parts.push("", "Technical", story.technical);
  if (story.acceptance.length) parts.push("", "Acceptance criteria", ...story.acceptance.map((a) => `- ${a}`));
  const code = story.elements.map((id) => elements.get(id)).filter((e) => !!e).map((e) => `- ${e.name} (${e.file}:${e.line})`);
  if (code.length) parts.push("", "Code", ...code);
  const deps = story.dependsOn.map((d) => byId.get(d)?.title).filter(Boolean);
  if (deps.length) parts.push("", "Depends on", ...deps.map((d) => `- ${d}`));
  if (target) parts.push("", `Target: ${target}`);
  return parts.join("\n");
}

function epicDescription(p: Project, e: Epic): string {
  const fs = p.functionalities.filter((f) => e.functionalityIds.includes(f.id));
  return [e.description, "", "Functionalities", ...fs.map((f) => `- ${f.name}${f.description ? `: ${f.description}` : ""}`)].join("\n");
}

/** Approved epics (with their stories, if written) as a Jira CSV import or Markdown. */
export function exportEpics(p: Project, inv: Inventory | undefined, format: "csv" | "md"): string {
  const epics = p.epics.filter((e) => e.status === "approved");
  const areaName = (id: string) => p.areas.find((a) => a.id === id)?.name ?? "";
  if (format === "csv") {
    // Jira's CSV importer: Issue Id and Parent Id link stories to their epic; the area is a label.
    const rows = [["Issue Id", "Parent Id", "Issue Type", "Summary", "Description", "Labels", "Story Points"]];
    let n = 1;
    for (const e of epics) {
      const epicNo = String(n++);
      const label = slug(areaName(e.areaId));
      rows.push([epicNo, "", "Epic", e.name, epicDescription(p, e), label, ""]);
      const byId = new Map(e.stories.map((s) => [s.id, s]));
      for (const s of e.stories) rows.push([String(n++), epicNo, "Story", s.title, storyDescription(s, inv, byId, e.storiesFor?.target ?? ""), label, String(POINTS[s.size])]);
    }
    return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  }
  const out = [`# ${p.repo.name}: epics`, "", p.summary, "", `Cartograph V2, commit ${p.sha.slice(0, 7)}${p.target ? `, target ${p.target}` : ""}.`, ""];
  for (const a of p.areas) {
    const list = epics.filter((e) => e.areaId === a.id);
    if (!list.length) continue;
    out.push(`## ${a.name}`, "");
    for (const e of list) {
      out.push(`### Epic: ${e.name}`, "", epicDescription(p, e).replace(/^Functionalities$/m, "**Functionalities**"), "");
      const byId = new Map(e.stories.map((s) => [s.id, s]));
      for (const s of e.stories) out.push(`#### ${s.title} (${s.size})`, "", storyDescription(s, inv, byId, e.storiesFor?.target ?? "").replace(/^(Technical|Acceptance criteria|Code|Depends on)$/gm, "**$1**"), "");
    }
  }
  return out.join("\n");
}
