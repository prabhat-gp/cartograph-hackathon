// The blueprint canvas: the reverse-engineered code as boxes and arrows, in
// lanes from left (what starts work) to right (data). No agent involved, so it
// is ready the moment a scan ends, and it stays the reference picture while the
// agents' functionalities and epics build on top of it.
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "@dagrejs/dagre";
import { X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { Button, Spinner, cn } from "../ui";
import { api } from "./api";
import { KindBadge } from "./parts";
import { CodeSearch } from "./Search";
import type { ProjectContext } from "./V2App";

interface BpNode { id: string; kind: string; name: string; lane: number; file: string; line: number; entries: { id: string; name: string; http?: string }[]; degree: number; sharedBy?: number }
interface BpEdge { id: string; from: string; to: string; kinds: string[]; count: number }
interface Blueprint { nodes: BpNode[]; edges: BpEdge[]; lanes: string[]; hidden: number; total: number }

export type MapFocus = { entry?: string; functionality?: string; epic?: string; area?: string; part?: string; whole?: string } | null;

/** More entry points than this and the map opens on the parts of the code, one at a time. */
const LARGE = 60;

const W = 248;
const GAP = 18;
const MAX_ENTRIES = 6;
const heightOf = (n: BpNode) => 52 + Math.min(n.entries.length, MAX_ENTRIES + 1) * 19 + (n.sharedBy ? 15 : 0);

/**
 * Layered left to right along the real call chain (dagre, as in V1's map).
 * Edges that point back into an earlier layer (a JSP form posting to its
 * controller) don't pull boxes backwards; the lane only breaks ties.
 */
function layout(bp: Blueprint) {
  const g = new dagre.graphlib.Graph({ multigraph: false });
  g.setGraph({ rankdir: "LR", nodesep: 16, ranksep: 90, marginx: 10, marginy: 40, ranker: "network-simplex" });
  g.setDefaultEdgeLabel(() => ({}));
  const lane = new Map(bp.nodes.map((n) => [n.id, n.lane]));
  const linked = new Set(bp.edges.flatMap((e) => [e.from, e.to]));
  const loose = bp.nodes.filter((n) => !linked.has(n.id));
  for (const n of bp.nodes) if (linked.has(n.id)) g.setNode(n.id, { width: W, height: heightOf(n) });
  for (const e of bp.edges) {
    // Keep arrows into an earlier lane out of the ranking so they don't drag layers around.
    if (lane.get(e.to)! < lane.get(e.from)!) continue;
    g.setEdge(e.from, e.to, { weight: lane.get(e.to) === lane.get(e.from) ? 1 : 2 });
  }
  dagre.layout(g);
  const xy = new Map<string, { x: number; y: number }>();
  let bottom = 0;
  let right = W * 4;
  for (const n of bp.nodes) {
    if (!linked.has(n.id)) continue;
    const p = g.node(n.id);
    xy.set(n.id, { x: p.x - W / 2, y: p.y - heightOf(n) / 2 });
    bottom = Math.max(bottom, p.y + heightOf(n) / 2);
    right = Math.max(right, p.x + W / 2);
  }
  // Boxes with no arrows (models, shared fragments, helpers) in rows underneath, grouped by kind.
  const perRow = Math.max(3, Math.floor(right / (W + 16)));
  let y = bottom + 70;
  let rowH = 0;
  loose.sort((a, b) => a.lane - b.lane || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)).forEach((n, i) => {
    if (i && i % perRow === 0) { y += rowH + 16; rowH = 0; }
    xy.set(n.id, { x: (i % perRow) * (W + 16), y });
    rowH = Math.max(rowH, heightOf(n));
  });
  return { xy, headers: [] as { id: string; label: string; x: number; count: number }[] };
}

interface BoxData extends Record<string, unknown> {
  n: BpNode;
  state: "base" | "dim" | "hot";
  onEntry: (id: string) => void;
}

const Box = memo(function Box({ data }: NodeProps<Node<BoxData>>) {
  const { n, state } = data;
  const more = n.entries.length - MAX_ENTRIES;
  return (
    <div className={cn("rounded-[5px] border bg-surface px-2.5 py-2 shadow-card transition-opacity", state === "hot" ? "border-accent ring-4 ring-accent/15" : "border-text/70", state === "dim" && "opacity-25")} style={{ width: W }}>
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle type="source" position={Position.Right} className="!opacity-0" />
      <KindBadge kind={n.kind} />
      <div className="mt-1 truncate text-[12.5px] font-semibold text-text" title={`${n.name}\n${n.file}:${n.line}`}>{n.name}</div>
      {n.entries.slice(0, MAX_ENTRIES).map((e) => (
        <button key={e.id} onClick={(ev) => { ev.stopPropagation(); data.onEntry(e.id); }} title="Show this flow"
          className="nodrag flex w-full items-center gap-1 truncate rounded-[3px] px-1 text-left font-mono text-[10.5px] leading-[19px] text-muted hover:bg-accent-soft hover:text-accent">
          <span className="truncate">{e.http ?? e.name}</span>
        </button>
      ))}
      {more > 0 && <div className="px-1 font-mono text-[10px] leading-[19px] text-faint">+{more} more</div>}
      {n.sharedBy && <div className="font-mono text-[10px] text-faint">included by {n.sharedBy} pages</div>}
    </div>
  );
});

const LaneHeader = memo(function LaneHeader({ data }: NodeProps<Node<{ label: string; count: number }>>) {
  return (
    <div style={{ width: W }} className="border-b border-text pb-1 font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">
      {data.label} <span className="text-faint/70">· {data.count}</span>
    </div>
  );
});

const nodeTypes = { box: Box, lane: LaneHeader };

const EDGE_COLOR: Record<string, string> = {
  http: "var(--accent)", renders: "#8a5a2b", includes: "#8a5a2b", places: "#2c6e6e", uses: "var(--edge)", runs: "#b07a1e", populates: "#7a4e8a",
};

function Canvas({ bp, focusKey, onOpen, onEntry }: { bp: Blueprint; focusKey: string; onOpen: (id: string) => void; onEntry: (id: string) => void }) {
  const [hot, setHot] = useState<string | null>(null);
  const { fitView } = useReactFlow();
  const { xy, headers } = useMemo(() => layout(bp), [bp]);
  const near = useMemo(() => {
    if (!hot) return null;
    const s = new Set([hot]);
    for (const e of bp.edges) if (e.from === hot || e.to === hot) { s.add(e.from); s.add(e.to); }
    return s;
  }, [hot, bp]);
  const nodes = useMemo<Node[]>(() => [
    ...headers.map((h) => ({ id: h.id, type: "lane", position: { x: h.x, y: 0 }, data: { label: h.label, count: h.count }, draggable: false, selectable: false })),
    ...bp.nodes.map((n) => ({
      id: n.id, type: "box", position: xy.get(n.id)!,
      data: { n, state: !near ? "base" : n.id === hot ? "hot" : near.has(n.id) ? "base" : "dim", onEntry } satisfies BoxData,
    })),
  ], [bp, xy, headers, near, hot, onEntry]);
  const edges = useMemo<Edge[]>(() => bp.edges.map((e) => {
    const on = !near || (near.has(e.from) && near.has(e.to) && (e.from === hot || e.to === hot));
    const color = EDGE_COLOR[e.kinds[0]] ?? "var(--edge)";
    return {
      id: e.id, source: e.from, target: e.to,
      label: hot && on ? e.kinds.join(" · ") : undefined,
      labelStyle: { fontSize: 10, fontFamily: "var(--font-mono)", fill: "var(--muted)" },
      labelBgStyle: { fill: "var(--surface)" },
      style: { stroke: on ? color : "var(--edge-dim)", strokeWidth: on && hot ? 2.2 : 1.3, opacity: on ? 1 : 0.35 },
      markerEnd: { type: MarkerType.ArrowClosed, color: on ? color : "var(--edge-dim)", width: 14, height: 14 },
      animated: !!hot && on && e.kinds.includes("http"),
    };
  }), [bp, near, hot]);
  useEffect(() => {
    const t = setTimeout(() => fitView({ padding: 0.12, duration: 300 }), 30);
    return () => clearTimeout(t);
  }, [focusKey, bp, fitView]);
  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} minZoom={0.1} maxZoom={1.6} proOptions={{ hideAttribution: true }}
      nodesConnectable={false} onNodeMouseEnter={(_, n) => n.type === "box" && setHot(n.id)} onNodeMouseLeave={() => setHot(null)}
      onNodeClick={(_, n) => n.type === "box" && onOpen(n.id)}>
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line)" />
      <Controls showInteractive={false} position="bottom-right" />
    </ReactFlow>
  );
}

export function BlueprintView({ ctx, focus, setFocus }: { ctx: ProjectContext; focus: MapFocus; setFocus: (f: MapFocus) => void }) {
  const [bp, setBp] = useState<Blueprint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const p = ctx.data.project;
  const [kind, id] = focus ? (Object.entries(focus).find(([, v]) => v) ?? []) : [];
  const q = kind && id && kind !== "whole" ? `?${kind}=${encodeURIComponent(id)}` : "";
  const parts = ctx.data.parts ?? [];
  // A large application isn't drawn whole by default: pick a part of the code first.
  const picking = !focus && parts.length > 1 && ctx.data.entryIndex.length > LARGE;
  useEffect(() => {
    setBp(null);
    setError(null);
    if (picking) return;
    let current = true;
    api<Blueprint>(`/projects/${ctx.repoKey}/blueprint${q}`).then((b) => current && setBp(b), (e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [ctx.repoKey, q, p.sha, picking]);
  const scopeLabel = !id ? null
    : kind === "entry" ? (p.entries[id]?.title ?? ctx.data.entryIndex.find((e) => e.id === id)?.name ?? id)
    : kind === "functionality" ? p.functionalities.find((f) => f.id === id)?.name
    : kind === "epic" ? p.epics.find((e) => e.id === id)?.name
    : kind === "part" ? parts.find((x) => x.id === id)?.label
    : kind === "whole" ? null
    : p.areas.find((a) => a.id === id)?.name;
  const scopeValue = kind && id ? `${kind}:${id}` : "";
  const approved = p.epics.some((e) => e.status === "approved");

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">Blueprint</span>
        <select value={scopeValue} aria-label="What to draw"
          onChange={(e) => { const [k, v] = e.target.value.split(":"); setFocus(k ? { [k]: v } : null); }}
          className="h-7 max-w-[300px] rounded-[4px] border border-line-strong bg-bg px-2 text-[12px]">
          {parts.length > 1 && ctx.data.entryIndex.length > LARGE ? (
            <>
              <option value="">Choose a part of the code…</option>
              <option value="whole:1">Whole application (busy)</option>
            </>
          ) : (
            <option value="">Whole application</option>
          )}
          {(kind === "entry" || kind === "functionality") && <option value={scopeValue}>{kind === "entry" ? "Flow" : "Functionality"} · {scopeLabel}</option>}
          {parts.length > 1 && (
            <optgroup label="Parts of the code">
              {parts.map((x) => <option key={x.id} value={`part:${x.id}`}>{x.label} ({x.entries})</option>)}
            </optgroup>
          )}
          {p.areas.map((a) => (
            <optgroup key={a.id} label={a.name}>
              <option value={`area:${a.id}`}>{a.name} (whole area)</option>
              {p.epics.filter((e) => e.areaId === a.id).map((e) => <option key={e.id} value={`epic:${e.id}`}>Epic · {e.name}</option>)}
            </optgroup>
          ))}
        </select>
        {(scopeLabel || kind === "whole") && <Button size="sm" variant="ghost" onClick={() => setFocus(null)}><X size={12} /> {picking || (parts.length > 1 && ctx.data.entryIndex.length > LARGE) ? "All parts" : "Whole application"}</Button>}
        <CodeSearch ctx={ctx} />
        <span className="ml-auto" />
        {bp && (
          <span className="font-mono text-[10.5px] text-faint max-lg:hidden">
            {bp.nodes.length} boxes · {bp.edges.length} arrows{bp.hidden > 0 ? ` · ${bp.hidden} quieter boxes left out (search finds them)` : ""}
          </span>
        )}
        {p.functionalities.length === 0 ? (
          <Button size="sm" variant="primary" disabled={ctx.busy} onClick={() => { void ctx.runJob(`/projects/${ctx.repoKey}/analyze`, {}); ctx.goTab("functionalities"); }}>Next · List the functionalities with agents →</Button>
        ) : (
          <Button size="sm" onClick={() => ctx.goTab(approved || ctx.data.breakdown.complete ? "epics" : "functionalities")}>{approved || ctx.data.breakdown.complete ? "Epics →" : "Functionalities →"}</Button>
        )}
      </div>
      <div className="relative min-h-0 flex-1 bg-canvas">
        {picking ? (
          <PartPicker parts={parts} total={ctx.data.entryIndex.length} onPick={(part) => setFocus({ part })} />
        ) : error ? <div className="p-8 text-danger">{error}</div> : !bp ? <div className="grid h-full place-items-center"><Spinner /></div> : bp.nodes.length === 0 ? (
          <div className="grid h-full place-items-center text-[13px] text-muted">Nothing to draw here.</div>
        ) : (
          <ReactFlowProvider>
            <Canvas bp={bp} focusKey={q} onOpen={ctx.openElement} onEntry={(id) => setFocus({ entry: id })} />
          </ReactFlowProvider>
        )}
      </div>
    </div>
  );
}

/** A large application, part by part: each card opens that part's blueprint. */
function PartPicker({ parts, total, onPick }: { parts: { id: string; label: string; entries: number }[]; total: number; onPick: (id: string) => void }) {
  const max = Math.max(...parts.map((x) => x.entries));
  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="mb-3 text-[13px] text-muted">
        {total} entry points in {parts.length} parts of the code, grouped by where they live. Open one to see its controllers, pages, services and data.
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {parts.map((x) => (
          <button key={x.id} onClick={() => onPick(x.id)}
            className="rounded-[5px] border border-line bg-surface px-3 py-2.5 text-left shadow-card hover:border-text">
            <div className="truncate text-[13px] font-medium text-text">{x.label}</div>
            <div className="mt-1.5 flex items-center gap-2">
              <div className="h-1 flex-1 rounded-full bg-line"><div className="h-1 rounded-full bg-accent" style={{ width: `${Math.max(4, (x.entries / max) * 100)}%` }} /></div>
              <span className="font-mono text-[10.5px] text-faint">{x.entries} entry point{x.entries === 1 ? "" : "s"}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
