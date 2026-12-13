import type { AgentRunStat } from "../../shared/graph";
import type { RepoSnapshot } from "../repo";
import { CARTOGRAPHER_PROMPT, READER_PROMPT, SCOUT_PROMPT } from "./prompts";
import { runAgent } from "./run";
import { OutputTooLongError } from "../../llm/client";
import { CartographerSchema, ReaderSchema, ScoutSchema, type ReaderGroup, type ReaderOutput } from "./schemas";
import type { BrainOptions, DraftGraph } from "./types";
import {
  budgetGroups, cleanFlows, concurrentMap, fallbackGroups, mergeComponents,
  checkReaderEdges, mergeReaderEdges, numberReaderEdges, remapEdges, renderFiles, scoutInput, toNode,
} from "./util";

export async function mapRepository(snapshot: RepoSnapshot, opts: BrainOptions = {}): Promise<DraftGraph> {
  opts.signal?.throwIfAborted();
  const agentStats: AgentRunStat[] = [];
  const progress = opts.onProgress;
  progress?.({ agent: "scout", phase: "start", message: `Scout · inspecting ${snapshot.tree.length} paths` });
  let scout;
  try {
    scout = await runAgent("scout", SCOUT_PROMPT, ScoutSchema, scoutInput(snapshot), opts, agentStats);
    progress?.({ agent: "scout", phase: "done", message: `Scout · found ${scout.stack.join(", ") || "the repository parts"}`,
      data: { components: scout.components.length, groups: scout.readerGroups.length } });
  } catch (error) {
    opts.signal?.throwIfAborted();
    if (error instanceof Error && error.name === "AbortError") throw error;
    progress?.({ agent: "scout", phase: "error", message: "Scout · failed; grouping files by directory" });
    scout = { stack: [], summary: "", components: [], readerGroups: fallbackGroups(snapshot.files), flowHints: [] };
  }
  const { groups, skipped } = budgetGroups(scout.readerGroups, snapshot.files);
  progress?.({ agent: "pipeline", phase: "progress",
    message: `Readers · ${groups.length} groups, ${snapshot.files.length - skipped} files${skipped ? `, ${skipped} skipped for budget` : ""}`,
    data: { groups: groups.length, skipped } });
  const files = new Map(snapshot.files.map((file) => [file.path, file]));
  const read = async (group: ReaderGroup, label: string, split: boolean): Promise<ReaderOutput> => {
    // Each reader sees the same original catalog; discoveries are merged after all finish.
    const groupFiles = group.files.map((path) => files.get(path)!);
    const input = `${JSON.stringify({ repo: snapshot.repo.name, catalog: scout.components, focus: group.focus })}\n\n${renderFiles(groupFiles)}`;
    const ask = async (text: string) =>
      checkReaderEdges(await runAgent("reader", READER_PROMPT, ReaderSchema, text, opts, agentStats, `reader:${group.name}`), groupFiles);
    try {
      let checked = await ask(input);
      // Most citations point at lines that aren't in this group's files: ask once more, naming them.
      if (checked.total >= 2 && checked.kept * 2 < checked.total) {
        progress?.({ agent: "reader", phase: "progress", message: `${label} · ${checked.total - checked.kept} of ${checked.total} citations are not in its files; asking again` });
        const note = `${input}\n\nYour previous answer cited lines that are not in the files above, for example:\n${checked.rejected.slice(0, 5).join("\n")}\n` +
          "Cite only lines that appear in the numbered files above, copying the snippet verbatim from that one line. Drop any dependency you cannot cite; return empty arrays if there is none.";
        try {
          const again = await ask(note);
          if (again.kept >= checked.kept) checked = again;
        } catch (error) {
          opts.signal?.throwIfAborted();
        }
      }
      return checked.output;
    } catch (error) {
      // Too much to report in one answer: read each half at once instead of retrying the whole.
      if (split && error instanceof OutputTooLongError && group.files.length > 1) {
        progress?.({ agent: "reader", phase: "progress", message: `${label} · too much for one answer; splitting in two` });
        const half = Math.ceil(group.files.length / 2);
        const parts = await Promise.all([
          read({ ...group, name: `${group.name} (a)`, files: group.files.slice(0, half) }, label, false),
          read({ ...group, name: `${group.name} (b)`, files: group.files.slice(half) }, label, false),
        ]);
        return { edges: parts.flatMap((p) => p.edges), newComponents: parts.flatMap((p) => p.newComponents), componentNotes: parts.flatMap((p) => p.componentNotes) };
      }
      throw error;
    }
  };
  // Every reader at once: the slowest group sets the pace, not the sum of two waves.
  const outputs = await concurrentMap(groups, groups.length, async (group, index): Promise<ReaderOutput> => {
    opts.signal?.throwIfAborted();
    const label = `Reader ${index + 1}/${groups.length} · ${group.name}`;
    progress?.({ agent: "reader", phase: "start", message: `${label} · ${group.files.length} files` });
    try {
      const output = await read(group, label, true);
      progress?.({ agent: "reader", phase: "done", message: `${label} · ${output.edges.length} arrows`,
        data: { edges: output.edges.length, components: output.newComponents.length } });
      return output;
    } catch (error) {
      opts.signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      progress?.({ agent: "reader", phase: "error", message: `${label} · failed after retry; skipped` });
      return { edges: [], newComponents: [], componentNotes: [] };
    }
  });
  opts.signal?.throwIfAborted();
  const catalog = mergeComponents([...scout.components, ...outputs.flatMap((output) => output.newComponents)]);
  const merged = mergeReaderEdges(numberReaderEdges(outputs));
  progress?.({ agent: "cartographer", phase: "start", message: `Cartographer · organizing ${merged.length} arrows` });
  const result = await runAgent("cartographer", CARTOGRAPHER_PROMPT, CartographerSchema, JSON.stringify({
    repo: snapshot.repo.name, catalog, summary: scout.summary, stack: scout.stack,
    flowHints: scout.flowHints,
    edges: merged.map(({ evidence: _, ...edge }) => edge),
    notes: outputs.flatMap((output) => output.componentNotes),
  }), opts, agentStats);
  const nodes = [...new Map(result.nodes.map((node) => [node.id, toNode(node)])).values()];
  const { edges, redirect } = remapEdges(merged, nodes, result.aliases);
  const flows = cleanFlows(result.flows.map((flow) => ({
    ...flow, steps: flow.steps.map((step) => ({ ...step, edge: redirect.get(step.edge) ?? step.edge })),
  })), edges);
  progress?.({ agent: "cartographer", phase: "done", message: `Cartographer · ${nodes.length} parts, ${edges.length} arrows, ${flows.length} flows`,
    data: { nodes: nodes.length, edges: edges.length, flows: flows.length } });
  return { nodes, edges, flows, summary: result.summary, stack: result.stack, agentStats };
}
