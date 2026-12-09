// V2 REST client and the shapes the server sends. Paths are relative, so the
// secret prefix (/<token>/app) carries over to /<token>/api/v2 by itself.
import type { Connections } from "../../../v2/connections";
import type { ElementKind, Inventory, InventoryElement, InventoryFile, InventoryLink } from "../../../v2/inventory/types";
import type { V2Job } from "../../../v2/jobs";
import type { Breakdown, Project } from "../../../v2/project";

export type { Connections, Link } from "../../../v2/connections";
export type { ElementKind, InventoryElement, InventoryFile } from "../../../v2/inventory/types";
export type { V2Job } from "../../../v2/jobs";
export type { Area, Breakdown, Epic, EntryNote, Functionality, Project, Story } from "../../../v2/project";
export type { EditOp } from "../../../v2/review";

export async function api<T>(path: string, init: { body?: unknown } = {}): Promise<T> {
  const res = await fetch(`api/v2${path}`, {
    method: init.body !== undefined ? "POST" : "GET",
    headers: init.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(res.ok ? "The server sent something unexpected." : `The server answered ${res.status}.`);
  }
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `The server answered ${res.status}.`);
  return data as T;
}

export interface ProjectSummary {
  key: string;
  repo: Project["repo"];
  sha: string;
  scannedAt: string;
  stack: string[];
  summary: string;
  stats?: Inventory["stats"];
  breakdown?: Omit<Breakdown, "unplacedEntries" | "withoutEpic"> & { unplacedEntries: number; withoutEpic: number };
  areas: number;
  epics: number;
  approvedEpics: number;
  job?: string;
}

export interface EntryRow {
  id: string;
  kind: ElementKind;
  name: string;
  file: string;
  line: number;
  http?: string;
}

export interface ProjectPayload {
  project: Project;
  summary: ProjectSummary;
  breakdown: Breakdown;
  connections: Connections;
  entryIndex: EntryRow[];
  /** Entry points grouped by where they live in the code, for mapping a large application part by part. */
  parts: { id: string; label: string; entries: number }[];
  unreached: number;
}

export interface Brief {
  id: string;
  kind: ElementKind | "unknown";
  name: string;
  file: string;
  line: number;
}

export interface ElementPayload {
  element: InventoryElement;
  outgoing: (InventoryLink & { target: Brief })[];
  incoming: (InventoryLink & { source: Brief })[];
  slice?: { id: string; depth: number; via?: string; entry?: boolean; element: Brief }[];
  code?: string;
  entry?: { title: string; summary: string; actor: string } | null;
  functionality?: { id: string; name: string };
}

export interface ElementsPage {
  total: number;
  elements: InventoryElement[];
}

export interface FilesPage {
  total: number;
  files: InventoryFile[];
}

export const enc = encodeURIComponent;
