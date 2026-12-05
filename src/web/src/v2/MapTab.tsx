// Map: the code blueprint read by the parsers, and the same code zoomed out to
// modules and the systems they talk to. Both come from the scan, with no agents,
// so they always agree.
import { ReactFlowProvider } from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";
import type { Architecture } from "../../../v2/architecture";
import type { Bridge } from "../bridge";
import { Graph, type NodeVisual } from "../Graph";
import { Card, CodeCite, Eyebrow, KindChip, Spinner } from "../ui";
import { api } from "./api";
import { BlueprintView, type MapFocus } from "./Blueprint";
import { Empty } from "./parts";
import type { ProjectContext } from "./V2App";

/** Step 1: the picture. The code blueprint or the architecture, both read from the code. */
export function MapTab({ ctx, focus, setFocus }: { ctx: ProjectContext; bridge?: Bridge; focus: MapFocus; setFocus: (f: MapFocus) => void }) {
  const [view, setView] = useState<"blueprint" | "architecture">("blueprint");
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b border-line bg-bg px-4 pt-2">
        {([["blueprint", "Code blueprint"], ["architecture", "Architecture"]] as const).map(([v, label]) => (
          <button key={v} onClick={() => setView(v)} aria-pressed={view === v}
            className={view === v ? "rounded-t-[4px] border border-b-0 border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-text" : "px-3 py-1.5 text-[12.5px] text-muted hover:text-text"}>
            {label}
          </button>
        ))}
        <span className="ml-3 pb-1 text-[11.5px] text-faint max-md:hidden">{view === "blueprint" ? "Every controller, facade, service, DAO, page and CMS item, read from the code." : "Modules and the databases, search and APIs they use, read from the code."}</span>
      </div>
      <div className="min-h-0 flex-1">
        {view === "blueprint" ? <BlueprintView ctx={ctx} focus={focus} setFocus={setFocus} /> : <ArchitectureView ctx={ctx} />}
      </div>
    </div>
  );
}

function ArchitectureView({ ctx }: { ctx: ProjectContext }) {
  const [arch, setArch] = useState<Architecture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const scannedAt = ctx.data.project.sha;
  useEffect(() => {
    let current = true;
    setArch(null);
    setError(null);
    api<Architecture>(`/projects/${ctx.repoKey}/architecture`).then(
      (a) => {
        if (current) setArch(a);
      },
      (e: Error) => {
        if (current) setError(e.message);
      },
    );
    // A slower answer for the project shown before must not replace this one's.
    return () => {
      current = false;
    };
  }, [ctx.repoKey, scannedAt]);
  const graph = arch?.graph;

  const node = graph?.nodes.find((n) => n.id === selected);
  const visuals = useMemo(() => {
    const nodeVisual: Record<string, NodeVisual> = {};
    const edgeVisual: Record<string, "selected" | "dim"> = {};
    if (graph && selected) {
      const near = new Set([selected]);
      for (const e of graph.edges) if (e.from === selected || e.to === selected) {
        near.add(e.from);
        near.add(e.to);
        edgeVisual[e.id] = "selected";
      }
      for (const n of graph.nodes) nodeVisual[n.id] = n.id === selected ? "selected" : near.has(n.id) ? "base" : "dim";
      for (const e of graph.edges) edgeVisual[e.id] ??= "dim";
    }
    return { nodeVisual, edgeVisual };
  }, [graph, selected]);

  if (error) return <Empty title="Couldn't draw the architecture">{error}</Empty>;
  if (!arch || !graph) return <div className="grid h-full place-items-center"><Spinner /></div>;
  if (!graph.nodes.length) return <Empty title="Nothing to draw yet">The scan found no code to group into modules.</Empty>;
  const edges = node ? graph.edges.filter((e) => e.from === node.id || e.to === node.id) : [];
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div className="flex h-full min-h-[520px]">
      <main className="relative min-w-0 flex-1 bg-canvas">
        <ReactFlowProvider>
          <Graph graph={graph} nodeVisual={visuals.nodeVisual} edgeVisual={visuals.edgeVisual} fitKey={`${ctx.repoKey}-${graph.sha}-${graph.nodes.length}`}
            onNodeClick={(id) => setSelected((s) => (s === id ? null : id))} onPaneClick={() => setSelected(null)} />
        </ReactFlowProvider>
        <div className="absolute top-3 left-3 max-w-[calc(100%-24px)] rounded-[4px] border border-line bg-surface/95 px-2.5 py-1.5 font-mono text-[10.5px] text-muted shadow-card">
          {graph.summary} Every arrow cites a line.
          {arch.stale && <span className="text-warn"> · Rescan to find databases, search and APIs.</span>}
        </div>
      </main>
      {node && (
        <aside className="w-[340px] shrink-0 overflow-y-auto border-l border-text bg-surface p-4 max-md:hidden">
          <KindChip kind={node.kind} />
          <h3 className="mt-1 mb-1 text-[16px] font-semibold text-text">{node.label}</h3>
          {node.tech && <div className="font-mono text-[11px] text-faint">{node.tech}</div>}
          <p className="mt-2 text-[12.5px] leading-relaxed text-text">{node.summary}</p>
          {node.details.length > 0 && <ul className="m-0 mb-3 space-y-0.5 pl-4 font-mono text-[11px] text-muted">{node.details.slice(0, 12).map((d) => <li key={d}>{d}</li>)}</ul>}
          {!edges.length && node.files.length > 0 && <Eyebrow className="mt-4">Where</Eyebrow>}
          {!edges.length && node.files.length > 0 && <ul className="m-0 space-y-0.5 pl-0 font-mono text-[11px] text-muted">{node.files.map((f) => <li key={`${f.path}:${f.line}`} className="list-none truncate">{f.path}{f.line ? `:${f.line}` : ""}</li>)}</ul>}
          {edges.length > 0 && <Eyebrow className="mt-4">Connections</Eyebrow>}
          <div className="space-y-3">
            {edges.map((e) => (
              <Card key={e.id} className="p-2.5">
                <div className="mb-1.5 text-[12px] text-text">{label(e.from)} <span className="text-faint">→</span> {label(e.to)} <span className="font-mono text-[10px] uppercase text-faint">{e.kind}</span></div>
                <div className="mb-1.5 text-[11.5px] text-muted">{e.label}</div>
                <CodeCite ev={e.evidence[0]} />
                {e.evidence.length > 1 && <ul className="m-0 mt-1.5 space-y-0.5 pl-0 font-mono text-[10.5px] text-faint">{e.evidence.slice(1).map((ev) => <li key={`${ev.path}:${ev.line}`} className="list-none truncate" title={ev.snippet}>{ev.path.split("/").slice(-2).join("/")}:{ev.line} · {ev.snippet}</li>)}</ul>}
              </Card>
            ))}
          </div>
        </aside>
      )}
    </div>
  );
}
