// The Story Writer: one approved epic in, its stories out. The checks after it
// are code, not a model: citations must be real elements of the epic's slices,
// and every entry point must be covered by a story (one repair turn asks for
// the missing ones; rules fill anything left).
import type { AgentRunStat } from "../../shared/graph";
import type { Inventory } from "../inventory/types";
import { type Area, type Epic, type Project, type Story, newId } from "../project";
import { allSlices, renderSlice } from "../slices";
import { STORY_WRITER_PROMPT, StoryWriterSchema } from "./prompts";
import { type RunOptions, runV2Agent } from "./run";
import type { z } from "zod";

type Draft = z.infer<typeof StoryWriterSchema>["stories"][number];

export interface WriteInput {
  inv: Inventory;
  project: Project;
  area: Area | undefined;
  epic: Epic;
  excerpts: Map<string, string>;
  /** The stack to rebuild on; empty means document and improve as built. */
  target: string;
}

export async function writeStories(input: WriteInput, opts: RunOptions = {}): Promise<{ stories: Story[]; notes: string[]; stats: AgentRunStat[] }> {
  const { inv, project, area, epic } = input;
  const functionalities = project.functionalities.filter((f) => epic.functionalityIds.includes(f.id));
  const stats: AgentRunStat[] = [];
  const run: RunOptions = { ...opts, stats };
  const byId = new Map(inv.elements.map((e) => [e.id, e]));
  const slices = allSlices(inv);
  const entryIds = functionalities.flatMap((f) => f.entryIds).filter((id) => slices.has(id));
  const entryRef = new Map(entryIds.map((id, i) => [id, `e${i + 1}`]));
  const refEntry = new Map([...entryRef].map(([id, r]) => [r, id]));
  const elRef = new Map<string, string>();
  const ref = (id: string) => {
    if (!elRef.has(id)) elRef.set(id, `x${elRef.size + 1}`);
    return elRef.get(id)!;
  };
  const refEl = () => new Map([...elRef].map(([id, r]) => [r, id]));
  const targetLine = input.target ? `Target: rebuild on ${input.target}` : "Target: none (document and improve as built)";
  const body = entryIds.map((id) => {
    const note = project.entries[id];
    const code = input.excerpts.get(id);
    return `ENTRY ${entryRef.get(id)}: ${note?.title ?? id}\n  ${note?.summary ?? ""} (actor: ${note?.actor ?? "User"})\n${renderSlice(slices.get(id)!, byId, ref)}${code ? `\n  code:\n${code.split("\n").slice(0, 20).map((l) => `    ${l}`).join("\n")}` : ""}`;
  });
  const prompt = [
    targetLine,
    `Application: ${project.repo.name} (${project.stack.join(", ")}) — ${project.summary}`,
    `Area: ${area?.name ?? "—"}`,
    `Epic: ${epic.name} — ${epic.description}`,
    `Functionalities: ${functionalities.map((f) => `${f.name} (${f.entryIds.map((id) => entryRef.get(id)).filter(Boolean).join(", ")})`).join("; ")}`,
    "",
    ...body,
  ].join("\n").slice(0, 90_000);

  let drafts: Draft[] = [];
  const epicNotes: string[] = [];
  try {
    opts.onProgress?.(`Story Writer · ${epic.name}: ${entryIds.length} entry points, ${elRef.size} code elements`);
    const out = await runV2Agent("story-writer", `story-writer ${epic.name}`, STORY_WRITER_PROMPT, StoryWriterSchema, prompt, run);
    drafts = out.stories;
    const covered = new Set(drafts.flatMap((s) => s.entries));
    const missing = [...refEntry.keys()].filter((r) => !covered.has(r));
    if (missing.length) {
      opts.onProgress?.(`Reviewer · ${missing.length} entry points have no story; asking for them`);
      try {
        const more = await runV2Agent("story-writer", `story-writer ${epic.name} (missing)`, STORY_WRITER_PROMPT, StoryWriterSchema,
          `${prompt}\n\nStories already written: ${drafts.map((s) => `${s.ref} ${s.title}`).join("; ")}\nWrite stories ONLY for these entry points, which no story covers yet: ${missing.join(", ")}. Number the new stories from s${drafts.length + 1}.`, run);
        drafts.push(...more.stories.map((s, i) => ({ ...s, ref: drafts.some((d) => d.ref === s.ref) ? `s${drafts.length + i + 1}` : s.ref })));
      } catch (error) {
        opts.signal?.throwIfAborted();
        epicNotes.push(`The Story Writer didn't cover every entry point (${(error as Error).message.slice(0, 60)}); rules added the rest.`);
      }
    }
  } catch (error) {
    opts.signal?.throwIfAborted();
    epicNotes.push(`The Story Writer failed (${(error as Error).message.slice(0, 80)}). These stories were made by rule from the inventory; edit them or write them again once the model is reachable.`);
  }

  // ------------------------------------------------------------ checks (code, not a model)
  const elements = refEl();
  // Refs are for the model only: in text, "Foo (x12)" becomes "Foo" and a bare x12 its element's name.
  const storyTitles = new Map(drafts.map((d) => [d.ref, d.title]));
  const clean = (t: string) => t
    .replace(/\s*\((?:refs?:?\s*)?[xe]\d+(?:\s*,\s*[xe]\d+)*\)/g, "")
    .replace(/\b(?:story\s+)?(s\d+)\b/gi, (m, r: string) => (storyTitles.has(r.toLowerCase()) ? `"${storyTitles.get(r.toLowerCase())}"` : m))
    .replace(/\b(x\d+)\b/g, (m) => byId.get(elements.get(m) ?? "")?.name ?? m)
    .replace(/\b(e\d+)\b/g, (m) => project.entries[refEntry.get(m) ?? ""]?.title ?? m);
  for (const d of drafts) {
    d.title = clean(d.title);
    d.userStory = clean(d.userStory);
    d.technical = clean(d.technical);
    d.acceptance = d.acceptance.map(clean);
  }
  const storyIds = new Map<string, string>();
  const stories: Story[] = drafts.map((d) => {
    const id = newId("s");
    storyIds.set(d.ref, id);
    const notes: string[] = [];
    const cited = d.elements.map((r) => elements.get(r)).filter((x): x is string => !!x);
    const dropped = d.elements.length - cited.length;
    if (dropped) notes.push(`${dropped} citation${dropped > 1 ? "s" : ""} to code that doesn't exist removed.`);
    const entries = d.entries.map((r) => refEntry.get(r)).filter((x): x is string => !!x);
    if (!cited.length) {
      cited.push(...(entries.length ? entries : entryIds.slice(0, 1)));
      notes.push("The Story Writer cited no existing code; linked to the entry points instead.");
    }
    return { id, title: d.title.trim(), userStory: d.userStory.trim(), technical: d.technical.trim(), acceptance: d.acceptance.map((a) => a.trim()).filter(Boolean), elements: [...new Set(cited)], entries, dependsOn: d.dependsOn, size: d.size, by: "agent", ...(notes.length ? { notes } : {}) };
  });
  for (const s of stories) s.dependsOn = s.dependsOn.map((r) => storyIds.get(r)).filter((x): x is string => !!x && x !== s.id);
  const covered = new Set(stories.flatMap((s) => s.entries));
  for (const id of entryIds) {
    if (covered.has(id)) continue;
    const note = project.entries[id];
    const slice = slices.get(id)!;
    const el = byId.get(id)!;
    stories.push({
      id: newId("s"),
      title: note?.title ?? el.name,
      userStory: `As a ${note?.actor ?? "user"}, I want to ${(note?.title ?? el.name).replace(/^./, (c) => c.toLowerCase())}, so that ${epic.name.toLowerCase()} works end to end.`,
      technical: `${input.target ? `Rebuild on ${input.target}: ` : ""}${slice.steps.slice(0, 12).map((s) => byId.get(s.id)?.name).filter(Boolean).join(" → ")}.`,
      acceptance: ["The behaviour matches the existing implementation for the main path.", "Errors are handled and shown to the user.", "Automated tests cover the main path."],
      elements: slice.steps.slice(0, 12).map((s) => s.id),
      entries: [id],
      dependsOn: [],
      size: slice.steps.length > 25 ? "L" : slice.steps.length > 8 ? "M" : "S",
      by: "rule",
      notes: ["Made by rule from the inventory because no story covered this entry point. Edit it or write the stories again."],
    });
  }
  return { stories, notes: epicNotes, stats };
}
