import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";
import { DIALOG_CONTRACT } from "../dialog-contract";
import type { MultiSelectAnswerField } from "../multi-select-model";
import type { PromptFeedback } from "../prompt-model";
import type { WizardAnswer, WizardAnswerField, WizardStepChip } from "../wizard-model";

// The cards of a form with several questions exist only on a screen read with certainty (ask-tabs.ts,
// claimAskTabs). On every other screen the card kind, its keys, its field and the rows a tap binds to are
// those of 4f3ad8860, the release before the tabbed readers (collie-4as, review exit of 2026-12-20).
// The screens are built from the 2.1.353 captures: a tab row cut or doubled, a plain read, a rule inside the
// question, a numbered continuation, a checkbox-like label, and a menu under prose that looks
// like a tab row. golden.json holds what 4f3ad8860 read on each of them, with the same summary as below. Since
// collie-9r3 nine differ on purpose: a rule inside the question no longer hides the tabs (three, now read whole),
// a pick-one card binds from the tab row down with its colours (four), a plain read of a question offers no answer (one), and
// a plain read of the review shows it, since its own rows prove it (one).

const DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "ask-several-golden");
/** A card in the words of golden.json: its kind, its keys, its field and the rows a tap binds to. */
interface CardSummary {
  kind: Block["kind"];
  phase?: string;
  question?: string;
  family?: string;
  incomplete?: boolean;
  pointer?: string | null;
  advanceLabel?: string;
  key?: string;
  options?: string[];
  actions?: string[];
  steps?: string;
  answers?: WizardAnswer[];
  field?: PromptFeedback | WizardAnswerField | MultiSelectAnswerField;
  region?: string;
}

const GOLDEN: Record<string, CardSummary[]> = JSON.parse(readFileSync(join(DIR, "golden.json"), "utf8"));

const keysOf = (keys: readonly string[]): string => JSON.stringify(keys);
const stepsOf = (steps: readonly WizardStepChip[] | null): string | undefined =>
  steps?.map((s) => `${s.current ? ">" : ""}${s.label}${s.answered ? "+" : ""}`).join(" ");

function summary(block: Block): CardSummary {
  switch (block.kind) {
    case "prompt-select": {
      const m = block.prompt;
      const options = m.options.map((o) => `${o.label}=${keysOf(o.keys)}`);
      return { kind: block.kind, question: m.question, family: m.family, options, field: m.feedback, region: DIALOG_CONTRACT["prompt-select"].region(m) };
    }
    case "wizard": {
      const m = block.wizard;
      const region = DIALOG_CONTRACT.wizard.region(m);
      if (m.phase === "review") return { kind: block.kind, phase: m.phase, incomplete: m.incomplete, steps: stepsOf(m.steps), answers: m.answers, region };
      const options = m.options.map((o) => `${o.label}=${keysOf(o.keys)}`);
      return { kind: block.kind, phase: m.phase, question: m.question, options, steps: stepsOf(m.steps), field: m.field, region };
    }
    case "multi-select": {
      const m = block.multi;
      const region = DIALOG_CONTRACT["multi-select"].region(m);
      if (m.phase !== "checkbox") return { kind: block.kind, phase: m.phase, region };
      const options = m.options.map((o) => `${o.label}=${JSON.stringify(o.n)}${o.checked ? "[x]" : "[ ]"}`);
      return { kind: block.kind, phase: m.phase, question: m.question, pointer: m.pointer, advanceLabel: m.advanceLabel, options, steps: stepsOf(m.steps), field: m.field, region };
    }
    case "menu":
      return { kind: block.kind, actions: block.menu.actions.map((a) => `${a.label}=${keysOf(a.keys)}`), region: DIALOG_CONTRACT.menu.region(block.menu) };
    case "unread-dialog":
      return { kind: block.kind, key: block.cancel.key, region: DIALOG_CONTRACT["unread-dialog"].region(block.cancel) };
    default:
      return { kind: block.kind };
  }
}

function cardsOf(name: string): CardSummary[] {
  const lines = splitLines(parseAnsi(readFileSync(join(DIR, name), "utf8")));
  return buildBlocks(lines, { agent: "claude" })
    .filter((b) => b.kind !== "raw")
    .map(summary);
}

describe("a form with several questions not read with certainty keeps the cards of 4f3ad8860", () => {
  it("holds 15 screens", () => {
    expect(Object.keys(GOLDEN)).toHaveLength(15);
  });

  it.each(Object.keys(GOLDEN))("%s: card kind, keys, field and bound rows as 4f3ad8860", (name) => {
    expect(cardsOf(name)).toEqual(GOLDEN[name]);
  });
});
