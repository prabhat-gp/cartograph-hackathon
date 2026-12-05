// Step 2: the complete list of what the application does. Each functionality is
// one or more entry points in business terms; a person renames, merges, splits
// or leaves things out of the migration, and sees what shares code with what.
import { Check, Map as MapIcon, Merge, Scissors, Search, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { Button, Spinner, cn } from "../ui";
import { type EditOp, type Functionality, api } from "./api";
import { ByBadge, Editable, Empty, EntryChip, Panel, Section } from "./parts";
import type { ProjectContext } from "./V2App";

type Filter = "all" | "no-epic" | "out" | "check";

export function useEdit(ctx: ProjectContext) {
  return async (op: EditOp, done?: string) => {
    try {
      await api(`/projects/${ctx.repoKey}/edit`, { body: op });
      await ctx.reload();
      if (done) ctx.toast(done);
      return true;
    } catch (e) {
      ctx.toast((e as Error).message, true);
      return false;
    }
  };
}

/** A plain-words line on how complete the breakdown is. */
export function BreakdownLine({ ctx }: { ctx: ProjectContext }) {
  const b = ctx.data.breakdown;
  if (!b.functionalities) return null;
  const parts = [`${b.entryPoints} entry points`, `${b.functionalities} functionalities`];
  if (b.outOfScope) parts.push(`${b.outOfScope} not migrated`);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
      <span className="text-muted">{parts.join(" · ")}</span>
      {b.complete ? (
        <span className="inline-flex items-center gap-1 text-ok"><Check size={13} /> Everything is placed. Epics can be approved.</span>
      ) : (
        <span className="text-warn">
          {b.unplacedEntries.length > 0 && `${b.unplacedEntries.length} entry point${b.unplacedEntries.length > 1 ? "s" : ""} not in a functionality`}
          {b.unplacedEntries.length > 0 && b.withoutEpic.length > 0 && " · "}
          {b.withoutEpic.length > 0 && `${b.withoutEpic.length} functionalit${b.withoutEpic.length > 1 ? "ies" : "y"} not in an epic`}
        </span>
      )}
    </div>
  );
}

export function Functionalities({ ctx }: { ctx: ProjectContext }) {
  const p = ctx.data.project;
  const b = ctx.data.breakdown;
  const edit = useEdit(ctx);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const epicOf = useMemo(() => new Map(p.epics.flatMap((e) => e.functionalityIds.map((id) => [id, e] as const))), [p.epics]);
  const areaName = (id: string) => p.areas.find((a) => a.id === id)?.name ?? "";
  const linksOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of ctx.data.connections.functionalities) {
      m.set(l.a, (m.get(l.a) ?? 0) + 1);
      m.set(l.b, (m.get(l.b) ?? 0) + 1);
    }
    return m;
  }, [ctx.data.connections]);

  if (!p.functionalities.length) {
    return (
      <Empty title="No functionalities yet"
        action={<Button variant="primary" disabled={ctx.busy} onClick={() => void ctx.runJob(`/projects/${ctx.repoKey}/analyze`, {})}>{ctx.busy ? <><Spinner /> Working…</> : <><Sparkles size={14} /> List the functionalities</>}</Button>}>
        Agents read every one of the {b.entryPoints} entry points the parsers found, describe each in business terms, and group them into functionalities and then epics.
        Anything the agents miss is filled in by rule, so the list is always complete.
      </Empty>
    );
  }

  const needle = q.trim().toLowerCase();
  const rows = p.functionalities.filter((f) => {
    if (filter === "no-epic" && (f.outOfScope || epicOf.has(f.id))) return false;
    if (filter === "out" && !f.outOfScope) return false;
    if (filter === "check" && f.by !== "rule") return false;
    if (!needle) return true;
    return [f.name, f.description, f.actor, epicOf.get(f.id)?.name ?? "", ...f.entryIds.map((id) => p.entries[id]?.title ?? id)].some((t) => t.toLowerCase().includes(needle));
  });
  const counts: Record<Filter, number> = {
    all: p.functionalities.length,
    "no-epic": b.withoutEpic.length,
    out: b.outOfScope,
    check: p.functionalities.filter((f) => f.by === "rule").length,
  };
  const togglePick = (id: string) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const pickedList = [...picked].filter((id) => p.functionalities.some((f) => f.id === id));
  const current = p.functionalities.find((f) => f.id === open);

  return (
    <div className="mx-auto w-full max-w-[1180px] px-6 py-6">
      <header className="mb-5 flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="m-0 font-serif text-[30px] font-normal text-text">Functionalities</h1>
          <p className="mt-1 mb-2 max-w-[720px] text-[13px] leading-relaxed text-muted">Everything this application does, from the code. Fix the list here: names, what belongs together, and what isn't migrated. Then group them into epics.</p>
          <BreakdownLine ctx={ctx} />
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" disabled={ctx.busy} title="Run the agents again over every entry point (your edits are replaced)" onClick={() => { if (window.confirm("Start over? The agents redo the whole breakdown, and your edits, approved epics and written stories are replaced.")) void ctx.runJob(`/projects/${ctx.repoKey}/analyze`, { full: true }); }}>Start over</Button>
          {b.unplacedEntries.length > 0 && <Button size="sm" disabled={ctx.busy} onClick={() => void ctx.runJob(`/projects/${ctx.repoKey}/analyze`, {})}><Sparkles size={13} /> Place the {b.unplacedEntries.length} new</Button>}
          <Button size="sm" variant="primary" onClick={() => ctx.goTab("epics")}>Epics →</Button>
        </div>
      </header>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative">
          <span className="sr-only">Filter functionalities</span>
          <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name, page or epic" className="h-8 w-[260px] rounded-[4px] border border-line-strong bg-bg pr-2 pl-8 text-[12.5px] outline-none focus:border-text" />
        </label>
        {([["all", "All"], ["no-epic", "Not in an epic"], ["check", "Filled by rule"], ["out", "Not migrated"]] as const).map(([f, label]) => (counts[f] > 0 || f === "all") && (
          <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
            className={cn("h-8 rounded-[4px] border px-2.5 text-[12px]", filter === f ? "border-text bg-surface text-text" : "border-line text-muted hover:text-text")}>
            {label} <span className="font-mono text-[10.5px] text-faint">{counts[f]}</span>
          </button>
        ))}
        {pickedList.length > 1 && (
          <div className="ml-auto flex items-center gap-2 rounded-[4px] border border-text bg-surface px-2 py-1">
            <span className="text-[12px] text-text">{pickedList.length} picked</span>
            <Button size="sm" onClick={async () => { if (await edit({ op: "merge-functionalities", ids: pickedList, intoId: pickedList[0] }, "Merged")) setPicked(new Set()); }}><Merge size={12} /> Merge into one</Button>
            <button type="button" onClick={() => setPicked(new Set())} className="text-[12px] text-muted hover:text-text">Clear</button>
          </div>
        )}
      </div>

      <div className="overflow-hidden rounded-[6px] border border-line bg-surface">
        <div className="grid grid-cols-[28px_minmax(0,1fr)_200px_90px] items-center gap-3 border-b border-line bg-surface-2 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-faint max-md:hidden">
          <span /> <span>Functionality</span> <span>Epic</span> <span className="text-right">Shares code</span>
        </div>
        <ul className="m-0 list-none p-0">
          {rows.map((f) => {
            const e = epicOf.get(f.id);
            return (
              <li key={f.id} className={cn("grid grid-cols-[28px_minmax(0,1fr)_200px_90px] items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0 max-md:grid-cols-[28px_minmax(0,1fr)]", open === f.id ? "bg-accent-soft" : "hover:bg-surface-2", f.outOfScope && "opacity-55")}>
                <input type="checkbox" aria-label={`Pick ${f.name}`} checked={picked.has(f.id)} onChange={() => togglePick(f.id)} className="size-3.5 accent-[var(--accent)]" />
                <button type="button" onClick={() => setOpen(f.id)} className="min-w-0 text-left">
                  <div className="flex items-center gap-2">
                    <span className={cn("truncate text-[13.5px] font-medium text-text", f.outOfScope && "line-through")}>{f.name}</span>
                    <ByBadge by={f.by} />
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[11.5px] text-muted">
                    <span className="shrink-0">{f.actor}</span>
                    <span className="text-faint">·</span>
                    <span className="truncate font-mono text-[10.5px] text-faint">{f.entryIds.length} entry point{f.entryIds.length > 1 ? "s" : ""}: {f.entryIds.slice(0, 3).map((id) => ctx.data.entryIndex.find((r) => r.id === id)?.http ?? p.entries[id]?.title ?? "").filter(Boolean).join(", ")}</span>
                  </div>
                </button>
                <div className="min-w-0 max-md:hidden">
                  {f.outOfScope ? <span className="text-[12px] text-faint">Not migrated</span> : e ? (
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] text-text">{e.name}</div>
                      <div className="truncate font-mono text-[10px] text-faint">{areaName(e.areaId)}</div>
                    </div>
                  ) : <span className="text-[12px] text-warn">No epic yet</span>}
                </div>
                <div className="text-right font-mono text-[11px] text-muted max-md:hidden">{linksOf.get(f.id) ? `${linksOf.get(f.id)} linked` : "—"}</div>
              </li>
            );
          })}
          {rows.length === 0 && <li className="px-4 py-8 text-center text-[13px] text-muted">Nothing matches.</li>}
        </ul>
      </div>

      {current && <FunctionalityPanel key={current.id} ctx={ctx} f={current} onOpen={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function FunctionalityPanel({ ctx, f, onOpen, onClose }: { ctx: ProjectContext; f: Functionality; onOpen: (id: string) => void; onClose: () => void }) {
  const p = ctx.data.project;
  const edit = useEdit(ctx);
  const [splitting, setSplitting] = useState<Set<string> | null>(null);
  const [splitName, setSplitName] = useState("");
  const epic = p.epics.find((e) => e.functionalityIds.includes(f.id));
  const links = ctx.data.connections.functionalities.filter((l) => l.a === f.id || l.b === f.id);
  const name = (id: string) => p.functionalities.find((x) => x.id === id)?.name ?? id;
  const row = (id: string) => ctx.data.entryIndex.find((r) => r.id === id);

  return (
    <Panel onClose={onClose} eyebrow={<>Functionality · {f.actor}</>}
      title={<Editable label="name" value={f.name} onSave={(v) => void edit({ op: "edit-functionality", id: f.id, name: v })} />}>
      <Editable label="description" multiline value={f.description} placeholder="Add a description" className="text-[13px] leading-relaxed text-text"
        onSave={(v) => void edit({ op: "edit-functionality", id: f.id, description: v })} />

      <div className="mt-4 mb-6 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => ctx.showOnMap({ functionality: f.id })}><MapIcon size={13} /> Show on map</Button>
        {f.entryIds.length > 1 && <Button size="sm" onClick={() => setSplitting(splitting ? null : new Set())}><Scissors size={13} /> Split</Button>}
        <Button size="sm" variant="ghost" onClick={() => void edit({ op: "set-out-of-scope", id: f.id, outOfScope: !f.outOfScope }, f.outOfScope ? "Back in the migration" : "Left out of the migration")}>
          {f.outOfScope ? "Migrate it after all" : "Don't migrate"}
        </Button>
      </div>

      <Section title="Epic">
        {f.outOfScope ? <p className="m-0 text-[12.5px] text-muted">Not migrated, so it belongs to no epic.</p> : (
          <select value={epic?.id ?? ""} aria-label="Epic" onChange={(e) => void edit({ op: "move-functionalities", ids: [f.id], toEpicId: e.target.value || null }, "Moved")}
            className="h-8 w-full rounded-[4px] border border-line-strong bg-bg px-2 text-[12.5px]">
            <option value="">No epic yet</option>
            {p.areas.map((a) => (
              <optgroup key={a.id} label={a.name}>
                {p.epics.filter((e) => e.areaId === a.id).map((e) => <option key={e.id} value={e.id}>{e.name}{e.status === "approved" ? " (approved)" : ""}</option>)}
              </optgroup>
            ))}
          </select>
        )}
        {epic?.status === "approved" && <p className="mt-1.5 mb-0 text-[11.5px] text-muted">Changing it reopens the approved epic.</p>}
      </Section>

      <Section title={`Entry points · ${f.entryIds.length}`}>
        {splitting && (
          <div className="mb-3 rounded-[4px] border border-text bg-bg p-3">
            <p className="m-0 mb-2 text-[12px] text-muted">Tick the entry points that become a new functionality.</p>
            <div className="flex gap-2">
              <input autoFocus value={splitName} onChange={(e) => setSplitName(e.target.value)} placeholder="Name of the new functionality" className="h-8 min-w-0 flex-1 rounded-[4px] border border-line-strong bg-surface px-2 text-[12.5px] outline-none focus:border-text" />
              <Button size="sm" variant="primary" disabled={!splitName.trim() || !splitting.size || splitting.size === f.entryIds.length}
                onClick={async () => { if (await edit({ op: "split-functionality", id: f.id, name: splitName, entryIds: [...splitting] }, "Split")) { setSplitting(null); setSplitName(""); } }}>
                Split off {splitting.size || ""}
              </Button>
            </div>
          </div>
        )}
        <ul className="m-0 list-none space-y-1 p-0">
          {f.entryIds.map((id) => {
            const note = p.entries[id];
            return (
              <li key={id} className="flex items-start gap-2 rounded-[4px] border border-line px-2.5 py-2">
                {splitting && <input type="checkbox" aria-label="Split this off" className="mt-1 size-3.5 accent-[var(--accent)]" checked={splitting.has(id)}
                  onChange={() => setSplitting((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 truncate text-[12.5px] font-medium text-text">{note?.title ?? row(id)?.name}</span>
                    {note && <ByBadge by={note.by} />}
                  </div>
                  {note?.summary && <p className="mt-0.5 mb-1 text-[12px] leading-relaxed text-muted">{note.summary}</p>}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <EntryChip row={row(id)} onClick={() => ctx.openElement(id)} />
                    <button type="button" onClick={() => ctx.showOnMap({ entry: id })} className="font-mono text-[10.5px] text-faint hover:text-accent">flow →</button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section title={`Connected through shared code · ${links.length}`}>
        {links.length === 0 ? <p className="m-0 text-[12.5px] text-muted">Shares no code with other functionalities beyond what everything uses.</p> : (
          <ul className="m-0 list-none space-y-1 p-0">
            {links.map((l) => {
              const other = l.a === f.id ? l.b : l.a;
              const usesOther = l.a === f.id ? l.aUsesB : l.bUsesA;
              const usedByOther = l.a === f.id ? l.bUsesA : l.aUsesB;
              return (
                <li key={other}>
                  <button type="button" onClick={() => onOpen(other)} className="w-full rounded-[4px] border border-line px-2.5 py-2 text-left hover:border-text">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text">{name(other)}</span>
                      {usesOther && <span className="shrink-0 font-mono text-[10px] text-accent">uses it</span>}
                      {usedByOther && <span className="shrink-0 font-mono text-[10px] text-accent">used by it</span>}
                      <span className="shrink-0 font-mono text-[10.5px] text-faint">{l.sharedCount} shared</span>
                    </div>
                    {l.shared.length > 0 && <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted">{l.shared.join(", ")}</div>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </Panel>
  );
}
