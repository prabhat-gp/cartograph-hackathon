// Search the whole inventory from the map, and see what no entry point reaches
// and which files the parsers could not read. Every result opens the code drawer.
import { Search as SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Spinner, cn } from "../ui";
import { type ElementsPage, type FilesPage, api, enc } from "./api";
import { KindBadge } from "./parts";
import type { ProjectContext } from "./V2App";

type Mode = "search" | "unreached" | "unread";

export function CodeSearch({ ctx }: { ctx: ProjectContext }) {
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<Mode | null>(null);
  const [els, setEls] = useState<ElementsPage | null>(null);
  const [files, setFiles] = useState<FilesPage | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const unread = ctx.data.summary.stats?.unreadFiles ?? 0;

  useEffect(() => {
    if (mode !== "search" && mode !== "unreached") return;
    if (mode === "search" && q.trim().length < 2) return setEls(null);
    setEls(null);
    const t = setTimeout(() => {
      const query = mode === "search" ? `q=${enc(q.trim())}` : `view=unreached${q.trim() ? `&q=${enc(q.trim())}` : ""}`;
      api<ElementsPage>(`/projects/${ctx.repoKey}/elements?${query}&limit=60`).then(setEls, () => setEls({ total: 0, elements: [] }));
    }, 180);
    return () => clearTimeout(t);
  }, [q, mode, ctx.repoKey]);
  useEffect(() => {
    if (mode === "unread" && !files) api<FilesPage>(`/projects/${ctx.repoKey}/files?status=unread`).then(setFiles, () => setFiles({ total: 0, files: [] }));
  }, [mode, files, ctx.repoKey]);
  useEffect(() => {
    if (!mode) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setMode(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMode(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [mode]);

  const pill = (m: Mode, label: string, n: number) => n > 0 && (
    <button type="button" onClick={() => setMode(mode === m ? null : m)} aria-pressed={mode === m}
      className={cn("h-7 shrink-0 rounded-[4px] border px-2 font-mono text-[10.5px]", mode === m ? "border-text text-text" : "border-line text-muted hover:text-text")}>
      {n} {label}
    </button>
  );

  return (
    <div ref={box} className="relative flex items-center gap-1.5">
      <label className="relative">
        <span className="sr-only">Search the code</span>
        <SearchIcon size={13} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-faint" />
        <input value={q} onChange={(e) => { setQ(e.target.value); setMode((m) => (m === "unreached" ? m : "search")); }} onFocus={() => q.trim().length >= 2 && setMode((m) => m ?? "search")}
          placeholder="Search classes, pages, URLs…" spellCheck={false}
          className="h-7 w-[230px] rounded-[4px] border border-line-strong bg-bg pr-2 pl-7 text-[12px] text-text outline-none placeholder:text-faint focus:border-text max-md:w-[150px]" />
      </label>
      {pill("unreached", "not reached", ctx.data.unreached)}
      {pill("unread", "unread files", unread)}
      {mode && (
        <div className="absolute top-9 left-0 z-30 max-h-[60vh] w-[min(520px,90vw)] overflow-y-auto rounded-[6px] border border-text bg-surface p-1.5 shadow-pop">
          {mode === "unread" ? (
            <>
              <p className="m-0 px-2 py-1.5 text-[11.5px] text-muted">Files no parser understands, or too large to read. Check them by hand so nothing is missed.</p>
              {!files ? <div className="p-3"><Spinner /></div> : files.files.map((f) => (
                <div key={f.path} className="flex items-center gap-2 px-2 py-1 font-mono text-[11px]">
                  <span className="min-w-0 flex-1 truncate text-text">{f.path}</span>
                  <span className="shrink-0 text-faint">{f.lines} lines</span>
                </div>
              ))}
            </>
          ) : (
            <>
              {mode === "unreached" && <p className="m-0 px-2 py-1.5 text-[11.5px] text-muted">Code no entry point leads to: dead code, or something started in a way the parsers don't see. {q.trim() ? "Filtered by your search." : ""}</p>}
              {!els ? (mode === "search" && q.trim().length < 2 ? null : <div className="p-3"><Spinner /></div>) : els.total === 0 ? (
                <div className="px-2 py-3 text-[12px] text-muted">Nothing matches.</div>
              ) : (
                <>
                  {els.elements.map((e) => (
                    <button key={e.id} type="button" onClick={() => { ctx.openElement(e.id); setMode(null); }}
                      className="flex w-full min-w-0 items-center gap-2 rounded-[3px] px-2 py-1.5 text-left hover:bg-surface-2">
                      <KindBadge kind={e.kind} />
                      <span className="min-w-0 truncate text-[12px] text-text">{e.name}</span>
                      <span className="ml-auto shrink-0 truncate font-mono text-[10px] text-faint">{e.file.split("/").pop()}:{e.line}</span>
                    </button>
                  ))}
                  {els.total > els.elements.length && <div className="px-2 py-1.5 font-mono text-[10.5px] text-faint">{els.total - els.elements.length} more; narrow the search</div>}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
