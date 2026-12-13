// Step 3: functionalities grouped into epics under areas. Agents propose; a
// person moves things around and approves each epic, sees how epics depend on
// each other and a suggested build order. An approved epic gets its stories,
// and approved epics export to Jira.
import { Background, BackgroundVariant, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow, ReactFlowProvider } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "@dagrejs/dagre";
import { Check, Download, Map as MapIcon, Plus, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { Button, Spinner, cn } from "../ui";
import { type Epic, type Story, api } from "./api";
import { BreakdownLine, useEdit } from "./Functionalities";
import { ByBadge, Editable, Empty, Panel, Section } from "./parts";
import type { ProjectContext } from "./V2App";

export function Epics({ ctx }: { ctx: ProjectContext }) {
  const p = ctx.data.project;
  const b = ctx.data.breakdown;
  const edit = useEdit(ctx);
  const [view, setView] = useState<"board" | "graph">("board");
  const [open, setOpen] = useState<string | null>(null);
  const [newArea, setNewArea] = useState<string | null>(null);
  const order = ctx.data.connections.order;
  const rank = new Map(order.map((id, i) => [id, i + 1]));
  const approved = p.epics.filter((e) => e.status === "approved");
  const loose = p.functionalities.filter((f) => b.withoutEpic.includes(f.id));

  if (!p.epics.length) {
    return (
      <Empty title="No epics yet"
        action={p.functionalities.length ? <Button onClick={() => ctx.goTab("functionalities")}>← Functionalities</Button> : <Button variant="primary" disabled={ctx.busy} onClick={() => void ctx.runJob(`/projects/${ctx.repoKey}/analyze`, {})}><Sparkles size={14} /> List the functionalities and epics</Button>}>
        Epics come from the functionalities: agents group related ones together under areas of the business. List the functionalities first.
      </Empty>
    );
  }

  const current = p.epics.find((e) => e.id === open);
  return (
    <div className="mx-auto w-full max-w-[1180px] px-6 py-6">
      <header className="mb-5 flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="m-0 font-serif text-[30px] font-normal text-text">Epics</h1>
          <p className="mt-1 mb-2 max-w-[720px] text-[13px] leading-relaxed text-muted">Functionalities grouped into epics, under areas. Move functionalities between epics and approve each epic; approved epics get their stories and go to Jira.</p>
          <BreakdownLine ctx={ctx} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TargetInput ctx={ctx} />
          <a href={approved.length ? `api/v2/projects/${ctx.repoKey}/export.csv` : undefined} download aria-disabled={!approved.length}
            className={cn("inline-flex h-8 items-center gap-1.5 rounded-[4px] border px-2.5 text-[12.5px]", approved.length ? "border-text bg-surface text-text hover:bg-accent-soft" : "pointer-events-none border-line text-faint")}
            title={approved.length ? "Approved epics and their stories, for Jira's CSV import" : "Approve an epic first"}>
            <Download size={13} /> Jira CSV
          </a>
          <a href={approved.length ? `api/v2/projects/${ctx.repoKey}/export.md` : undefined} download aria-disabled={!approved.length}
            className={cn("inline-flex h-8 items-center rounded-[4px] px-2 text-[12.5px]", approved.length ? "text-muted hover:text-text" : "pointer-events-none text-faint")}>Markdown</a>
        </div>
      </header>

      <div className="mb-4 flex items-center gap-2">
        {([["board", "By area"], ["graph", "Dependencies"]] as const).map(([v, label]) => (
          <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
            className={cn("h-8 rounded-[4px] border px-3 text-[12.5px]", view === v ? "border-text bg-surface text-text" : "border-line text-muted hover:text-text")}>{label}</button>
        ))}
        <span className="ml-2 font-mono text-[11px] text-faint">{approved.length} of {p.epics.length} approved · {p.areas.length} areas</span>
        <span className="ml-auto" />
        {newArea === null ? <Button size="sm" variant="ghost" onClick={() => setNewArea("")}><Plus size={13} /> Area</Button> : (
          <form className="flex gap-1.5" onSubmit={async (e) => { e.preventDefault(); if (newArea.trim() && (await edit({ op: "new-area", name: newArea }))) setNewArea(null); }}>
            <input autoFocus value={newArea} onChange={(e) => setNewArea(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setNewArea(null)} placeholder="Area name" className="h-8 w-[180px] rounded-[4px] border border-line-strong bg-bg px-2 text-[12.5px] outline-none focus:border-text" />
            <Button size="sm" type="submit" disabled={!newArea.trim()}>Add</Button>
          </form>
        )}
      </div>

      {loose.length > 0 && (
        <div className="mb-5 rounded-[6px] border border-warn/40 bg-warn/[0.05] p-3">
          <div className="mb-2 text-[12.5px] font-medium text-text">{loose.length} functionalit{loose.length > 1 ? "ies are" : "y is"} not in an epic yet. Epics can be approved once everything has a place.</div>
          <ul className="m-0 grid list-none gap-1.5 p-0 sm:grid-cols-2">
            {loose.map((f) => (
              <li key={f.id} className="flex items-center gap-2 rounded-[4px] border border-line bg-surface px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-text">{f.name}</span>
                <select value="" aria-label={`Epic for ${f.name}`} onChange={(e) => e.target.value === "__out" ? void edit({ op: "set-out-of-scope", id: f.id, outOfScope: true }) : void edit({ op: "move-functionalities", ids: [f.id], toEpicId: e.target.value })}
                  className="h-7 max-w-[200px] rounded-[4px] border border-line-strong bg-bg px-1.5 text-[12px]">
                  <option value="">Put in epic…</option>
                  {p.areas.map((a) => <optgroup key={a.id} label={a.name}>{p.epics.filter((e) => e.areaId === a.id).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>)}
                  <option value="__out">Don't migrate</option>
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}

      {view === "board" ? (
        <div className="space-y-7">
          {p.areas.map((a) => {
            const epics = p.epics.filter((e) => e.areaId === a.id).sort((x, y) => (rank.get(x.id) ?? 0) - (rank.get(y.id) ?? 0));
            return (
              <section key={a.id}>
                <div className="mb-2.5 flex items-baseline gap-3 border-b border-line pb-1.5">
                  <h2 className="m-0 text-[15px] font-semibold text-text"><Editable label="area name" value={a.name} onSave={(v) => void edit({ op: "edit-area", id: a.id, name: v })} /></h2>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{a.description}</span>
                  <button type="button" className="text-[12px] text-muted hover:text-text" onClick={() => void edit({ op: "new-epic", areaId: a.id, name: "New epic" }, "Epic added")}>+ Epic</button>
                  {!epics.length && <button type="button" className="text-[12px] text-muted hover:text-danger" onClick={() => void edit({ op: "delete-area", id: a.id })}>Remove area</button>}
                </div>
                {epics.length === 0 ? <p className="m-0 text-[12.5px] text-faint">No epics in this area.</p> : (
                  <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
                    {epics.map((e) => <li key={e.id}><EpicCard ctx={ctx} e={e} rank={rank.get(e.id)} active={open === e.id} onOpen={() => setOpen(e.id)} /></li>)}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <EpicGraph ctx={ctx} rank={rank} onOpen={setOpen} />
      )}

      {current && <EpicPanel key={current.id} ctx={ctx} e={current} rank={rank.get(current.id)} onOpen={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function TargetInput({ ctx }: { ctx: ProjectContext }) {
  const [v, setV] = useState(ctx.data.project.target);
  const save = async () => {
    if (v.trim() === ctx.data.project.target) return;
    try {
      await api(`/projects/${ctx.repoKey}/target`, { body: { target: v } });
      await ctx.reload();
    } catch (e) {
      ctx.toast((e as Error).message, true);
    }
  };
  return (
    <label className="flex items-center gap-2 text-[12px] text-muted">
      Migrating to
      <input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => void save()} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        placeholder="e.g. Next.js + Commerce Cloud APIs" className="h-8 w-[240px] rounded-[4px] border border-line-strong bg-bg px-2 text-[12.5px] text-text outline-none focus:border-text" />
    </label>
  );
}

function StatusTag({ e }: { e: Epic }) {
  return e.status === "approved"
    ? <span className="inline-flex shrink-0 items-center gap-1 rounded-[3px] bg-ok/12 px-1.5 py-[1px] font-mono text-[10px] font-medium uppercase tracking-wide text-ok"><Check size={10} /> approved</span>
    : <span className="inline-flex shrink-0 items-center rounded-[3px] bg-surface-3 px-1.5 py-[1px] font-mono text-[10px] font-medium uppercase tracking-wide text-muted">draft</span>;
}

function EpicCard({ ctx, e, rank, active, onOpen }: { ctx: ProjectContext; e: Epic; rank?: number; active: boolean; onOpen: () => void }) {
  const p = ctx.data.project;
  const fs = p.functionalities.filter((f) => e.functionalityIds.includes(f.id));
  const deps = ctx.data.connections.epics.filter((l) => (l.a === e.id && l.aUsesB) || (l.b === e.id && l.bUsesA)).length;
  return (
    <button type="button" onClick={onOpen}
      className={cn("flex h-full w-full flex-col rounded-[6px] border bg-surface p-3.5 text-left shadow-card transition-colors", active ? "border-accent ring-2 ring-accent/15" : e.status === "approved" ? "border-ok/50 hover:border-ok" : "border-line hover:border-text")}>
      <div className="flex items-center gap-2">
        {rank && <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 font-mono text-[10px] text-muted" title="Suggested build order">{rank}</span>}
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-text">{e.name}</span>
        <StatusTag e={e} />
      </div>
      <p className="mt-1.5 mb-2.5 line-clamp-2 text-[12px] leading-relaxed text-muted">{e.description}</p>
      <ul className="m-0 mb-2.5 list-none space-y-0.5 p-0">
        {fs.slice(0, 4).map((f) => <li key={f.id} className="truncate text-[12px] text-text">· {f.name}</li>)}
        {fs.length > 4 && <li className="font-mono text-[10.5px] text-faint">+{fs.length - 4} more</li>}
      </ul>
      <div className="mt-auto flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-faint">
        <span>{fs.length} functionalit{fs.length === 1 ? "y" : "ies"}</span>
        {deps > 0 && <span>needs {deps} epic{deps > 1 ? "s" : ""} first</span>}
        {e.stories.length > 0 && <span className={e.storiesFor?.outdated ? "text-warn" : "text-ok"}>{e.stories.length} stories{e.storiesFor?.outdated ? " · outdated" : ""}</span>}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------- dependencies

interface EpicNodeData extends Record<string, unknown> {
  e: Epic;
  area: string;
  rank?: number;
}

const NW = 230;
const NH = 74;

const EpicNode = memo(function EpicNode({ data }: NodeProps<Node<EpicNodeData>>) {
  const { e, area, rank } = data;
  return (
    <div className={cn("rounded-[6px] border bg-surface px-3 py-2 shadow-card", e.status === "approved" ? "border-ok" : "border-text/70")} style={{ width: NW, height: NH }}>
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle type="source" position={Position.Right} className="!opacity-0" />
      <div className="flex items-center gap-1.5">
        {rank && <span className="grid size-[18px] shrink-0 place-items-center rounded-full bg-surface-3 font-mono text-[9.5px] text-muted">{rank}</span>}
        <span className="truncate font-mono text-[9.5px] uppercase tracking-wide text-faint">{area}</span>
      </div>
      <div className="mt-1 truncate text-[13px] font-semibold text-text">{e.name}</div>
      <div className="mt-0.5 flex items-center gap-2"><StatusTag e={e} /><span className="font-mono text-[10px] text-faint">{e.functionalityIds.length} func.</span></div>
    </div>
  );
});

const nodeTypes = { epic: EpicNode };

/** Epics left to right in build order: an arrow means "needed by", a dashed line shared code. */
function EpicGraph({ ctx, rank, onOpen }: { ctx: ProjectContext; rank: Map<string, number>; onOpen: (id: string) => void }) {
  const p = ctx.data.project;
  const links = ctx.data.connections.epics;
  const { nodes, edges } = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 22, ranksep: 110, marginx: 20, marginy: 20 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const e of p.epics) g.setNode(e.id, { width: NW, height: NH });
    const deps: [string, string][] = [];
    for (const l of links) {
      if (l.aUsesB) deps.push([l.b, l.a]);
      if (l.bUsesA) deps.push([l.a, l.b]);
    }
    for (const [from, to] of deps) g.setEdge(from, to);
    dagre.layout(g);
    const area = (id: string) => p.areas.find((a) => a.id === id)?.name ?? "";
    const nodes: Node[] = p.epics.map((e) => {
      const n = g.node(e.id);
      return { id: e.id, type: "epic", position: { x: n.x - NW / 2, y: n.y - NH / 2 }, data: { e, area: area(e.areaId), rank: rank.get(e.id) } satisfies EpicNodeData };
    });
    const edges: Edge[] = [
      ...deps.map(([from, to]) => ({ id: `d-${from}-${to}`, source: from, target: to, style: { stroke: "var(--accent)", strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: "var(--accent)", width: 14, height: 14 } })),
      ...links.filter((l) => !l.aUsesB && !l.bUsesA).map((l) => ({ id: `s-${l.a}-${l.b}`, source: l.a, target: l.b, style: { stroke: "var(--edge-dim)", strokeDasharray: "4 4", strokeWidth: 1.1 } })),
    ];
    return { nodes, edges };
  }, [p.epics, p.areas, links, rank]);
  return (
    <div className="overflow-hidden rounded-[6px] border border-line">
      <div className="h-[min(620px,70vh)] bg-canvas">
        <ReactFlowProvider>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15 }} minZoom={0.2} maxZoom={1.5} nodesConnectable={false} proOptions={{ hideAttribution: true }}
            onNodeClick={(_, n) => onOpen(n.id)}>
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line)" />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line bg-surface px-3 py-2 text-[11.5px] text-muted">
        <span className="flex items-center gap-1.5"><span className="h-[2px] w-5 bg-accent" /> needed by (its code is called)</span>
        <span className="flex items-center gap-1.5"><span className="w-5 border-t border-dashed" style={{ borderColor: "var(--edge)" }} /> shares code</span>
        <span>Numbers are a suggested build order: what others need comes first.</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- one epic

function EpicPanel({ ctx, e, rank, onOpen, onClose }: { ctx: ProjectContext; e: Epic; rank?: number; onOpen: (id: string) => void; onClose: () => void }) {
  const p = ctx.data.project;
  const edit = useEdit(ctx);
  const [merging, setMerging] = useState(false);
  const fs = p.functionalities.filter((f) => e.functionalityIds.includes(f.id));
  const links = ctx.data.connections.epics.filter((l) => l.a === e.id || l.b === e.id);
  const epicName = (id: string) => p.epics.find((x) => x.id === id)?.name ?? id;
  const needs = links.filter((l) => (l.a === e.id ? l.aUsesB : l.bUsesA)).map((l) => (l.a === e.id ? l.b : l.a));
  const neededBy = links.filter((l) => (l.a === e.id ? l.bUsesA : l.aUsesB)).map((l) => (l.a === e.id ? l.b : l.a));
  const shares = links.filter((l) => !needs.includes(l.a === e.id ? l.b : l.a) && !neededBy.includes(l.a === e.id ? l.b : l.a));
  const stale = e.storiesFor && (e.storiesFor.outdated || e.storiesFor.target !== p.target);
  const writing = ctx.busy;

  return (
    <Panel onClose={onClose}
      eyebrow={<span className="flex items-center gap-2">Epic{rank ? ` · #${rank} in build order` : ""} <StatusTag e={e} /> <ByBadge by={e.by} /></span>}
      title={<Editable label="epic name" value={e.name} onSave={(v) => void edit({ op: "edit-epic", id: e.id, name: v })} />}>
      <Editable label="description" multiline value={e.description} placeholder="Add a description" className="text-[13px] leading-relaxed text-text"
        onSave={(v) => void edit({ op: "edit-epic", id: e.id, description: v })} />

      <div className="mt-4 mb-6 flex flex-wrap items-center gap-2">
        {e.status === "approved" ? (
          <Button size="sm" variant="ghost" onClick={() => void edit({ op: "reopen-epic", id: e.id }, "Reopened")}><RotateCcw size={13} /> Reopen</Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!fs.length} onClick={() => void edit({ op: "approve-epic", id: e.id }, `${e.name} approved`)}><Check size={13} /> Approve epic</Button>
        )}
        <Button size="sm" onClick={() => ctx.showOnMap({ epic: e.id })}><MapIcon size={13} /> Show on map</Button>
        <select value={e.areaId} aria-label="Area" onChange={(ev) => void edit({ op: "move-epic", id: e.id, toAreaId: ev.target.value })} className="h-8 rounded-[4px] border border-line-strong bg-bg px-2 text-[12px]">
          {p.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </div>

      {!ctx.data.breakdown.complete && e.status !== "approved" && (
        <p className="-mt-3 mb-5 text-[12px] text-warn">Epics are approved against the complete list: place every functionality first (see the top of the page).</p>
      )}

      <Section title={`Functionalities · ${fs.length}`}>
        <ul className="m-0 list-none space-y-1 p-0">
          {fs.map((f) => (
            <li key={f.id} className="flex items-center gap-2 rounded-[4px] border border-line px-2.5 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2"><span className="truncate text-[12.5px] font-medium text-text">{f.name}</span><ByBadge by={f.by} /></div>
                <div className="truncate text-[11px] text-muted">{f.description}</div>
              </div>
              <select value={e.id} aria-label={`Move ${f.name}`} onChange={(ev) => void edit({ op: "move-functionalities", ids: [f.id], toEpicId: ev.target.value || null }, "Moved")}
                className="h-7 max-w-[150px] shrink-0 rounded-[4px] border border-line bg-bg px-1 text-[11.5px] text-muted">
                <option value={e.id}>Move to…</option>
                {p.epics.filter((x) => x.id !== e.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                <option value="">No epic</option>
              </select>
            </li>
          ))}
          {fs.length === 0 && <li className="text-[12.5px] text-muted">Empty. Move functionalities here from other epics or the Functionalities list.</li>}
        </ul>
      </Section>

      <Section title="Connections">
        {links.length === 0 ? <p className="m-0 text-[12.5px] text-muted">Independent: shares no code with other epics beyond what everything uses.</p> : (
          <dl className="m-0 space-y-2.5 text-[12.5px]">
            {needs.length > 0 && <div><dt className="mb-1 text-muted">Needs first (calls their code)</dt><dd className="m-0 flex flex-wrap gap-1.5">{needs.map((id) => <EpicLink key={id} name={epicName(id)} onClick={() => onOpen(id)} />)}</dd></div>}
            {neededBy.length > 0 && <div><dt className="mb-1 text-muted">Needed by</dt><dd className="m-0 flex flex-wrap gap-1.5">{neededBy.map((id) => <EpicLink key={id} name={epicName(id)} onClick={() => onOpen(id)} />)}</dd></div>}
            {shares.length > 0 && (
              <div><dt className="mb-1 text-muted">Shares code with</dt>
                <dd className="m-0 space-y-1">{shares.map((l) => {
                  const other = l.a === e.id ? l.b : l.a;
                  return <button key={other} type="button" onClick={() => onOpen(other)} className="block w-full truncate rounded-[4px] border border-line px-2 py-1 text-left hover:border-text"><span className="text-text">{epicName(other)}</span> <span className="font-mono text-[10.5px] text-faint">{l.shared.slice(0, 4).join(", ")}</span></button>;
                })}</dd>
              </div>
            )}
          </dl>
        )}
      </Section>

      <Section title={`Stories${e.stories.length ? ` · ${e.stories.length}` : ""}`}
        action={e.status === "approved" && (
          <Button size="sm" variant={e.stories.length && !stale ? "ghost" : "primary"} disabled={writing} onClick={() => { if (e.stories.length && !window.confirm("Rewrite the stories? The ones written now, including any you edited or added, are replaced.")) return; void ctx.runJob(`/projects/${ctx.repoKey}/stories`, { epicIds: [e.id] }); }}>
            {writing ? <><Spinner /> Working…</> : <><Sparkles size={13} /> {e.stories.length ? "Rewrite stories" : "Write stories"}</>}
          </Button>
        )}>
        {e.status !== "approved" ? <p className="m-0 text-[12.5px] text-muted">Stories are written once the epic is approved.</p> : (
          <>
            {stale && e.stories.length > 0 && <p className="m-0 mb-2 text-[12px] text-warn">{e.storiesFor?.outdated ? "The epic changed since these were written." : `Written for ${e.storiesFor?.target || "no target"}; the target is now ${p.target || "none"}.`} Rewrite to bring them up to date.</p>}
            {e.notes?.map((n) => <p key={n} className="m-0 mb-2 text-[12px] text-warn">{n}</p>)}
            {!p.target && !e.stories.length && <p className="m-0 mb-2 text-[12px] text-muted">Set “Migrating to” at the top so stories describe the rebuild on the new stack.</p>}
            <ul className="m-0 list-none space-y-2 p-0">
              {e.stories.map((s) => <StoryItem key={s.id} ctx={ctx} epic={e} s={s} />)}
            </ul>
            <button type="button" className="mt-2 text-[12px] text-muted hover:text-text" onClick={() => void edit({ op: "add-story", epicId: e.id, title: "New story" })}>+ Add a story</button>
          </>
        )}
      </Section>

      <Section title="More">
        <div className="flex flex-wrap gap-2">
          {merging ? (
            <select autoFocus defaultValue="" aria-label="Merge into" onBlur={() => setMerging(false)}
              onChange={(ev) => ev.target.value && void edit({ op: "merge-epics", ids: [e.id], intoId: ev.target.value }, "Merged").then((ok) => ok && onOpen(ev.target.value))}
              className="h-8 rounded-[4px] border border-line-strong bg-bg px-2 text-[12px]">
              <option value="">Merge into…</option>
              {p.epics.filter((x) => x.id !== e.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          ) : <Button size="sm" variant="ghost" onClick={() => setMerging(true)}>Merge into another epic</Button>}
          <Button size="sm" variant="ghost" onClick={async () => { if (await edit({ op: "delete-epic", id: e.id }, "Epic removed; its functionalities have no epic now")) onClose(); }}><Trash2 size={13} /> Remove epic</Button>
        </div>
      </Section>
    </Panel>
  );
}

function EpicLink({ name, onClick }: { name: string; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="rounded-[4px] border border-line px-2 py-0.5 text-[12px] text-text hover:border-text">{name}</button>;
}

function StoryItem({ ctx, epic, s }: { ctx: ProjectContext; epic: Epic; s: Story }) {
  const edit = useEdit(ctx);
  const [open, setOpen] = useState(false);
  const set = (fields: Partial<Pick<Story, "title" | "userStory" | "technical" | "acceptance" | "size">>) => void edit({ op: "edit-story", epicId: epic.id, storyId: s.id, ...fields });
  return (
    <li className="rounded-[4px] border border-line bg-bg">
      <div className="flex items-center gap-2 px-2.5 py-2">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="min-w-0 flex-1 truncate text-left text-[12.5px] font-medium text-text">{s.title}</button>
        <ByBadge by={s.by} />
        <select value={s.size} aria-label="Size" onChange={(ev) => set({ size: ev.target.value as Story["size"] })} className="h-6 rounded-[3px] border border-line bg-surface px-1 font-mono text-[10.5px]">
          {(["S", "M", "L"] as const).map((x) => <option key={x}>{x}</option>)}
        </select>
      </div>
      {open && (
        <div className="space-y-3 border-t border-line px-2.5 py-2.5 text-[12.5px]">
          <Editable label="title" value={s.title} onSave={(v) => set({ title: v })} className="font-medium text-text" />
          <Editable label="user story" multiline value={s.userStory} placeholder="As a …, I want …, so that …" onSave={(v) => set({ userStory: v })} className="leading-relaxed text-text" />
          <div>
            <div className="mb-1 font-mono text-[10px] uppercase tracking-[0.12em] text-faint">Technical</div>
            <Editable label="technical notes" multiline value={s.technical} placeholder="How to build it" onSave={(v) => set({ technical: v })} className="whitespace-pre-wrap leading-relaxed text-muted" />
          </div>
          <div>
            <div className="mb-1 font-mono text-[10px] uppercase tracking-[0.12em] text-faint">Acceptance criteria · one per line</div>
            <Editable label="acceptance criteria" multiline value={s.acceptance.join("\n")} placeholder="Add criteria" onSave={(v) => set({ acceptance: v.split("\n") })} className="whitespace-pre-wrap leading-relaxed text-muted" />
          </div>
          {s.elements.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {s.elements.slice(0, 12).map((id) => (
                <button key={id} type="button" onClick={() => ctx.openElement(id)} className="rounded-[3px] border border-line px-1.5 py-[1px] font-mono text-[10.5px] text-muted hover:border-text hover:text-text">{id.split(/[.#:/]/).filter(Boolean).slice(-2).join(".")}</button>
              ))}
            </div>
          )}
          {s.notes?.map((n) => <p key={n} className="m-0 text-[11.5px] text-warn">{n}</p>)}
          <button type="button" onClick={() => void edit({ op: "delete-story", epicId: epic.id, storyId: s.id }, "Story removed")} className="text-[12px] text-muted hover:text-danger">Remove story</button>
        </div>
      )}
    </li>
  );
}
