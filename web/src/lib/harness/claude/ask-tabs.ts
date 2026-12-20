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
import { ASK_FORM_ROWS, ASK_TABS_HEADER, askTabsRowAbove, hasSeveralQuestions, isBlank, isRuleRow, lineText } from "./markers";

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
  const submitCurrent = isMarked(submit);
  // One tab is current at most. Anything else is a theme we do not know, and the step would be a guess.
  if (chips.filter((chip) => chip.current).length + Number(submitCurrent) > 1) return null;
  return { chips, submitCurrent };
}

/** Whether the read says which tab is current. A plain read marks none, and then two tabs that ask the same words
 *  with the same options cannot be told apart: no card may be offered for one of them. */
export function knowsCurrentTab(tabs: AskTabs): boolean {
  return tabs.submitCurrent || tabs.chips.some((chip) => chip.current);
}

/** The rows a footer of a form with several questions may wrap onto. */
const FOOTER_ROWS = 3;

/**
 * The rows the unread-dialog card binds its keys to on a form with several questions that no reader took: from the
 * tab row, or else from the nearest rule, down to the last row. At least what the menu it stands in for bound, so
 * an Escape or an Enter armed on one question never reaches another one. Undefined on any other screen.
 */
export function severalQuestionsRegion(texts: string[]): string | undefined {
  let fi = texts.length - 1;
  while (fi >= 0 && isBlank(texts[fi]!)) fi--;
  if (fi < 0) return undefined;
  const tabs = askTabsRowAbove(texts, fi, ASK_FORM_ROWS);
  if (tabs >= 0) return texts.slice(tabs, fi + 1).join("\n");
  if (!hasSeveralQuestions(texts, Math.max(0, fi - FOOTER_ROWS), fi)) return undefined;
  for (let i = fi - 1; i >= 0 && i >= fi - ASK_FORM_ROWS; i--) {
    if (isRuleRow(texts, i)) return texts.slice(i + 1, fi + 1).join("\n");
  }
  return undefined;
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
