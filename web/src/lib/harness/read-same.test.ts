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

describe("a checkbox question whose advance sends the ticks at once (omp 19's Ask form, collie-07p)", () => {
  const card = (ticked: readonly number[], direct: boolean): MultiSelectModel => ({
    phase: "checkbox",
    question: "Which beds?",
    options: ["Basil", "Tomatoes"].map((label, i) => ({ n: i + 1, label, checked: ticked.includes(i + 1) })),
    escape: null,
    pointer: "option",
    pointerRow: 1,
    steps: null,
    advanceLabel: "Submit",
    advanceKeys: ["Enter"],
    toggle: "walk",
    signature: "Which beds?",
    regionSignature: "Which beds?",
    advanceNeedsTick: direct,
  });

  it("drops a held Submit when a tick changed, and only there", () => {
    expect(multiSelectsReadSame(card([1], true), card([1], true), { acts: "answers" })).toBe(true);
    expect(multiSelectsReadSame(card([1], true), card([1, 2], true), { acts: "answers" })).toBe(false);
    expect(multiSelectsReadSame(card([1], true), card([1, 2], true), { acts: "row", n: 1 })).toBe(true);
    // A review page stands between the ticks and the agent on the others.
    expect(multiSelectsReadSame(card([1], false), card([1, 2], false), { acts: "answers" })).toBe(true);
  });
});
