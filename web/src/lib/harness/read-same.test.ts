import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines, type Block } from "@/lib/blocks";
import { readerBlocks } from "@/lib/surface/lift";
import { multiSelectsReadSame, type MultiSelectModel } from "./multi-select-model";
import { previewsReadSame } from "./preview-model";
import { promptsReadSame } from "./prompt-model";
import { WALK_PAIRS } from "./walk-pairs";
import { wizardsReadSame } from "./wizard-model";

// covers: web/src/lib/harness/prompt-model.ts
// covers: web/src/lib/harness/wizard-model.ts
// covers: web/src/lib/harness/multi-select-model.ts
// covers: web/src/lib/harness/preview-model.ts

// What "the same dialog" is for a press (hooks/use-press-guard.ts), on real captures of every harness: a
// pointer that moved, a box that was ticked and a field that filled are one dialog to the person reading it
// (collie-phw). The dialogs that must differ are in components/press-guard.test.tsx.

function dialogOf(name: string, agent: string): Block {
  const raw = readFileSync(join(import.meta.dirname, "..", "..", "fixtures", "panes", name), "utf8");
  const block = readerBlocks(splitLines(parseAnsi(raw)), agent).find((b) => b.kind !== "raw");
  if (block === undefined) throw new Error(`${name} lifts no card`);
  return block;
}

function readSame(a: Block, b: Block): boolean {
  if (a.kind === "prompt-select" && b.kind === "prompt-select") return promptsReadSame(a.prompt, b.prompt);
  if (a.kind === "wizard" && b.kind === "wizard") return wizardsReadSame(a.wizard, b.wizard);
  if (a.kind === "multi-select" && b.kind === "multi-select") return multiSelectsReadSame(a.multi, b.multi);
  if (a.kind === "preview-select" && b.kind === "preview-select") return previewsReadSame(a.preview, b.preview);
  throw new Error(`${a.kind} and ${b.kind} are no pair`);
}

const SAME: readonly (readonly [agent: string, a: string, b: string])[] = [
  // The Switch model pair too: a note about the effort level fades from its top edge between the two captures (collie-81h F23).
  ...WALK_PAIRS,
  ["grok", "grok--permission-rm.txt", "grok--permission-rm-moved.txt"],
  ["claude", "claude--v2-1-353-ask-several-live-q3-many-open--w120.txt", "claude--v2-1-353-ask-several-live-q3-many-ticked--w120.txt"],
  ["claude", "claude--v2-1-353-ask-several-live-q4-on-field--w120.txt", "claude--v2-1-353-ask-several-live-q4-typed--w120.txt"],
  ["claude", "claude--v2304-select-preview-cjk.txt", "claude--v2304-select-preview-cjk-moved.txt"],
  ["opencode", "oc--question--multi.txt", "oc--question--multi--toggled.txt"],
  ["opencode", "oc--question--three--q2-multi.txt", "oc--question--three--q2-multi--toggled.txt"],
];

describe("a dialog redrawn reads the same", () => {
  it.each(SAME)("%s: %s and %s", (agent, a, b) => {
    const [one, two] = [dialogOf(a, agent), dialogOf(b, agent)];
    expect([readSame(one, one), readSame(one, two), readSame(two, one)]).toEqual([true, true, true]);
  });
});

describe("the advance of a checkbox question with no tabs, which may send the ticks at once (collie-07p)", () => {
  // Claude Code 2.1.339's form of one question: its own two captures, before and after a tick.
  const shown = (name: string): MultiSelectModel => {
    const card = dialogOf(name, "claude");
    if (card.kind !== "multi-select") throw new Error(`${name} is no pick-many question`);
    return card.multi;
  };
  const open = shown("claude--v2-1-339-select-multi-open--w120.txt");
  const ticked = shown("claude--v2-1-339-select-multi-toggled--w120.txt");

  it("drops a held advance when a tick changed, and keeps an unchanged one", () => {
    expect([open.phase, open.phase === "checkbox" && open.steps]).toEqual(["checkbox", null]);
    expect(multiSelectsReadSame(open, open, { acts: "answers" })).toBe(true);
    expect(multiSelectsReadSame(open, ticked, { acts: "answers" })).toBe(false);
    expect(multiSelectsReadSame(open, ticked, { acts: "question" })).toBe(true);
  });

  it("keeps a held advance that only opens the review (OpenCode's one question, collie-5i5)", () => {
    const [one, two] = ["oc--question--multi.txt", "oc--question--multi--toggled.txt"].map((name) => dialogOf(name, "opencode"));
    if (one?.kind !== "multi-select" || two?.kind !== "multi-select") throw new Error("the captures are no pick-many question");
    expect([one.multi.phase === "checkbox" && one.multi.steps, one.multi.phase === "checkbox" && one.multi.advanceKeys]).toEqual([null, ["Tab"]]);
    expect(multiSelectsReadSame(one.multi, two.multi, { acts: "answers" })).toBe(true);
  });

});
