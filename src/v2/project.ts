// A V2 project: one repository broken down for a migration.
//
//   Area           a part of the business ("Storefront", "Back office")
//    └ Epic        a group of functionalities a team delivers together; approved by a person
//       └ Functionality   one thing the application does ("Apply a voucher"), backed by
//                          one or more entry points in the code (endpoints, routes, jobs…)
//
// Stories are written only for approved epics. Stored as JSON next to V1's
// data (dataDir()/v2), written atomically.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AgentRunStat, RepoRef } from "../shared/graph";
import { dataDir } from "../server/store";
import type { Inventory } from "./inventory/types";

export type Author = "agent" | "rule" | "human";

/** What one entry point does, described from its code. */
export interface EntryNote {
  title: string;
  summary: string;
  actor: string;
  /** The area the Reader placed it in; a functionality's area follows its entry points. */
  area: string;
  by: Author;
}

export interface Functionality {
  id: string;
  name: string;
  description: string;
  actor: string;
  entryIds: string[];
  /** Not being migrated (dead or retired functionality): needs no epic. */
  outOfScope?: boolean;
  /** The epic it left when it was marked not migrated, so migrating it again puts it back. */
  formerEpicId?: string;
  by: Author;
}

export interface Area {
  id: string;
  name: string;
  description: string;
}

export interface Story {
  id: string;
  title: string;
  userStory: string;
  technical: string;
  acceptance: string[];
  /** Inventory element ids this story changes or builds on. */
  elements: string[];
  /** Entry points this story covers. */
  entries: string[];
  dependsOn: string[];
  size: "S" | "M" | "L";
  by: Author;
  notes?: string[];
}

export interface Epic {
  id: string;
  areaId: string;
  name: string;
  description: string;
  functionalityIds: string[];
  status: "draft" | "approved";
  approvedAt?: string;
  by: Author;
  stories: Story[];
  /** The target the stories were written for, and whether the epic changed since. */
  storiesFor?: { target: string; at: string; outdated?: boolean };
  notes?: string[];
}

export interface HistoryEntry {
  at: string;
  action: string;
  detail: string;
}

export interface Project {
  version: 2;
  key: string;
  repo: RepoRef;
  branch?: string;
  sha: string;
  scannedAt: string;
  stack: string[];
  summary: string;
  analysis?: { sha: string; at: string; agents: AgentRunStat[] };
  entries: Record<string, EntryNote>;
  functionalities: Functionality[];
  areas: Area[];
  epics: Epic[];
  /** The stack the application moves to; stories describe rebuilding on it. Empty: document as built. */
  target: string;
  history: HistoryEntry[];
}

export const newId = (prefix: string) => `${prefix}_${randomUUID().slice(0, 8)}`;

export function emptyProject(repo: RepoRef, sha: string): Project {
  return { version: 2, key: repo.key, repo, sha, scannedAt: new Date().toISOString(), stack: [], summary: "", entries: {}, functionalities: [], areas: [], epics: [], target: "", history: [] };
}

// ---------------------------------------------------------------- storage

const dir = () => path.join(dataDir(), "v2");
const projectFile = (key: string) => path.join(dir(), `${key}.project.json`);
const inventoryFile = (key: string) => path.join(dir(), `${key}.inventory.json`);
const projects = new Map<string, Project>();
const inventories = new Map<string, Inventory>();

async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

/** A key names a file; one from a request must not be able to leave the v2 folder. */
const safeKey = (key: string) => /^[\w.-]+$/.test(key) && !key.includes("..");

export function loadProject(key: string): Project | undefined {
  if (!safeKey(key)) return undefined;
  if (projects.has(key)) return projects.get(key);
  const file = projectFile(key);
  if (!existsSync(file)) return undefined;
  const p = JSON.parse(readFileSync(file, "utf8")) as Project;
  // An older layout (V2 before areas and functionalities) is rescanned from scratch.
  if (p.version !== 2) return undefined;
  projects.set(key, p);
  return p;
}

export async function saveProject(p: Project): Promise<void> {
  projects.set(p.key, p);
  await writeAtomic(projectFile(p.key), JSON.stringify(p, null, 1));
}

export function listProjects(): Project[] {
  const d = dir();
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".project.json"))
    .map((f) => loadProject(f.replace(/\.project\.json$/, "")))
    .filter((p): p is Project => !!p)
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
}

export function loadInventory(key: string): Inventory | undefined {
  if (!safeKey(key)) return undefined;
  if (inventories.has(key)) return inventories.get(key);
  const file = inventoryFile(key);
  if (!existsSync(file)) return undefined;
  const inv = JSON.parse(readFileSync(file, "utf8")) as Inventory;
  // Keep only a couple in memory: a big inventory is tens of megabytes.
  if (inventories.size >= 2) inventories.delete(inventories.keys().next().value!);
  inventories.set(key, inv);
  return inv;
}

export async function saveInventory(key: string, inv: Inventory): Promise<void> {
  inventories.delete(key);
  inventories.set(key, inv);
  await writeAtomic(inventoryFile(key), JSON.stringify(inv));
}

/** Test hook: forget cached state so a fresh data dir is read. */
export function resetProjectCache(): void {
  projects.clear();
  inventories.clear();
}

// ---------------------------------------------------------------- is the breakdown complete?

export interface Breakdown {
  entryPoints: number;
  /** Entry points no functionality holds yet. */
  unplacedEntries: string[];
  functionalities: number;
  outOfScope: number;
  /** In-scope functionalities no epic holds yet. */
  withoutEpic: string[];
  /** Every entry point is in a functionality and every in-scope functionality in an epic. */
  complete: boolean;
}

export function breakdown(p: Project, inv: Inventory): Breakdown {
  const placed = new Set(p.functionalities.flatMap((f) => f.entryIds));
  const unplacedEntries = inv.entryPoints.filter((id) => !placed.has(id));
  const inEpic = new Set(p.epics.flatMap((e) => e.functionalityIds));
  const withoutEpic = p.functionalities.filter((f) => !f.outOfScope && !inEpic.has(f.id)).map((f) => f.id);
  return {
    entryPoints: inv.entryPoints.length,
    unplacedEntries,
    functionalities: p.functionalities.length,
    outOfScope: p.functionalities.filter((f) => f.outOfScope).length,
    withoutEpic,
    complete: inv.entryPoints.length > 0 && unplacedEntries.length === 0 && withoutEpic.length === 0,
  };
}

export function log(p: Project, action: string, detail: string): void {
  p.history.unshift({ at: new Date().toISOString(), action, detail });
  p.history = p.history.slice(0, 200);
}

/** An approved epic whose content changed goes back to draft; its stories are flagged. */
export function epicChanged(p: Project, epic: Epic, why: string): void {
  if (epic.storiesFor) epic.storiesFor.outdated = true;
  if (epic.status === "approved") {
    epic.status = "draft";
    epic.approvedAt = undefined;
    log(p, "epic reopened", `${epic.name}: ${why}`);
  }
}

/**
 * After a new scan: drop entry points that no longer exist, drop functionalities
 * left empty (and take them out of their epics), and reopen what changed.
 */
export function reconcile(p: Project, inv: Inventory): { added: number; removed: number } {
  const now = new Set(inv.entryPoints);
  const before = new Set(p.functionalities.flatMap((f) => f.entryIds));
  let removed = 0;
  const touched = new Set<string>();
  for (const f of p.functionalities) {
    const kept = f.entryIds.filter((id) => now.has(id));
    if (kept.length !== f.entryIds.length) touched.add(f.id);
    removed += f.entryIds.length - kept.length;
    f.entryIds = kept;
  }
  const gone = new Set(p.functionalities.filter((f) => !f.entryIds.length).map((f) => f.id));
  p.functionalities = p.functionalities.filter((f) => !gone.has(f.id));
  for (const e of p.epics) {
    const kept = e.functionalityIds.filter((id) => !gone.has(id));
    const changed = kept.length !== e.functionalityIds.length || e.functionalityIds.some((id) => touched.has(id));
    e.functionalityIds = kept;
    if (changed) epicChanged(p, e, "its code changed in the latest scan");
  }
  for (const id of Object.keys(p.entries)) if (!now.has(id)) delete p.entries[id];
  return { added: inv.entryPoints.filter((id) => !before.has(id)).length, removed };
}
