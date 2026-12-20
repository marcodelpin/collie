// The tab row of an AskUserQuestion form with SEVERAL questions, Claude Code 2.1.353
// (claude--v2-1-353-ask-several-*.txt):
//
//   `  Ask  Color \u2714   Size   Day   Submit`
//
// It does the job of the older stepper (`\u2190  \u2612 Color  \u2610 Size  \u2714 Submit  \u2192`) with no glyph and no arrow. A tab is
// its label between two spaces, one space apart from the next, so three spaces stand between two labels. A check
// follows the label of an answered question, the last tab is `Submit`, and reverse video alone marks the current
// one. The wizard reader takes the pick-one questions and the review, the multi-select reader the pick-many ones.

import type { StyledLine } from "../../blocks";
import type { WizardStepChip } from "../wizard-model";
import { ASK_TABS_HEADER, isRuleRow, lineText } from "./markers";

const ASK_WORD = /^\s*Ask {2}/;
/** The space between two labels. Two spaces are a label's own, so a header that holds them stays one label. */
const BETWEEN_TABS = / {3,}/;
const ANSWERED = / \u2714$/u;

export interface AskTabs {
  chips: WizardStepChip[];
  /** The `Submit` tab is the current one: the review is on the screen. */
  submitCurrent: boolean;
}

/**
 * Parse the tab row, or null when it is not one read whole: at least two questions, then `Submit`. A row that a
 * narrow pane cut or wrapped has no `Submit` at its end and is refused here; that it still means several questions
 * is `hasSeveralQuestions` in markers.ts. On a read with no styling no chip is `current`, as with the older stepper.
 */
export function parseAskTabs(line: StyledLine): AskTabs | null {
  const text = lineText(line);
  if (!ASK_TABS_HEADER.test(text.trim())) return null;
  const start = ASK_WORD.exec(text)?.[0].length;
  if (start === undefined) return null;
  const tabs: { label: string; at: number }[] = [];
  let at = start;
  for (const label of text.slice(start).trimEnd().split(BETWEEN_TABS)) {
    const found = text.indexOf(label, at);
    tabs.push({ label, at: found });
    at = found + label.length;
  }
  const submit = tabs.pop();
  if (submit?.label !== "Submit" || tabs.length < 2) return null;
  // By column, not by the words: two questions may share a header.
  const marked = markedColumns(line);
  const isMarked = (tab: { at: number }) => marked.some(([from, to]) => tab.at >= from && tab.at < to);
  const chips = tabs.map((tab) => ({ label: tab.label.replace(ANSWERED, ""), answered: ANSWERED.test(tab.label), current: isMarked(tab) }));
  if (chips.some((chip) => chip.label === "")) return null;
  // How many tabs are current is the claim rule's question (claimAskTabs).
  return { chips, submitCurrent: isMarked(submit) };
}

/** The footer of this form when it stands on one row: what a footer is from its first hint to its last. */
const ONE_ROW_FOOTER = /^\u2191\/\u2193 to navigate \u00b7 .+ \u00b7 esc to cancel$/u;
const POINTER_ROW = /^\s*\u276f/u;

/**
 * The one claim rule of the three cards of this form (pick one, pick many, the review). The tab row at `header` is
 * read whole with `Submit` last, exactly one tab is in reverse video, the dialog's rule is the row directly above
 * it, the footer is row `fi` alone, and one row between them carries the pointer. Anything else, a plain read
 * included, is not read with certainty: null, and the screen goes to the readers of 4f3ad8860 (collie-4as).
 */
export function claimAskTabs(lines: StyledLine[], texts: string[], header: number, fi: number): AskTabs | null {
  const tabs = parseAskTabs(lines[header]!);
  if (tabs === null) return null;
  if (tabs.chips.filter((chip) => chip.current).length + Number(tabs.submitCurrent) !== 1) return null;
  if (header < 1 || !isRuleRow(texts, header - 1)) return null;
  if (!ONE_ROW_FOOTER.test(texts[fi]!.trim())) return null;
  let pointers = 0;
  for (let i = header + 1; i < fi; i++) if (POINTER_ROW.test(texts[i]!)) pointers++;
  return pointers === 1 ? tabs : null;
}

/** The columns painted with a background, which is how the parser hands on reverse video. */
function markedColumns(line: StyledLine): [from: number, to: number][] {
  const out: [number, number][] = [];
  let at = 0;
  for (const segment of line.segments) {
    const end = at + segment.text.length;
    if (segment.bg !== undefined) out.push([at, end]);
    at = end;
  }
  return out;
}

/**
 * The tab row as a dialog's identity holds it: the labels, which one is current, and the checks of the OTHER
 * tabs. The current tab gains its check from a ticked box and loses it with the last one, which a macro of ours
 * does itself. With no current tab known (a plain read) no check is held, for the same reason.
 */
export function askTabsIdentity(chips: readonly WizardStepChip[]): string {
  const known = chips.some((chip) => chip.current);
  return chips.map((chip) => (chip.current ? `> ${chip.label}` : known && chip.answered ? `\u2714 ${chip.label}` : chip.label)).join(" | ");
}
