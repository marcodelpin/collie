// The tab row of an AskUserQuestion form with SEVERAL questions, Claude Code 2.1.353 to
// 2.1.358 (claude--v2-1-353-ask-several-*.txt, claude--v2358-ask-tabs-*.txt):
//
//   `  Ask  Color \u2714   Size   Day   Submit`
//
// It does the job of the older stepper (`\u2190  \u2612 Color  \u2610 Size  \u2714 Submit  \u2192`) with no glyph and no arrow. A tab is
// its label between two spaces, one space apart from the next, so three spaces stand between two labels. A check
// follows the label of an answered question, the last tab is `Submit`, and reverse video alone marks the current
// one. The wizard reader takes the pick-one questions and the review, the multi-select reader the pick-many ones.

import type { StyledLine } from "../../blocks";
import type { WizardStepChip } from "../wizard-model";
import type { KeyHintFooter } from "../menu-hints";
import { canonicalStyledLines, encodeStyledRegion } from "../../styled-region";
import { ASK_TABS_HEADER, isBlank, isRuleRow, lineText } from "./markers";

const ASK_WORD = /^\s*Ask {2}/;
/** The space between two labels. Two spaces are a label's own, so a header that holds them stays one label. */
const BETWEEN_TABS = / {3,}/;
const ANSWERED = / \u2714$/u;

export interface AskTabs {
  chips: WizardStepChip[];
  /** The `Submit` tab is the current one: the review is on the screen. */
  submitCurrent: boolean;
  /** The last row the tabs fill: the question starts under it. */
  to: number;
}

/**
 * Parse the tabs on the rows [`from` ... `to`], or null when they are not read whole: at least two questions, then
 * `Submit`. A narrow pane wraps them between two labels, never inside one (2.1.358 at 56 columns). Tabs that are
 * cut have no `Submit` at their end and are refused here; that they still mean several questions is
 * `hasSeveralQuestions` in markers.ts. On a read with no styling no chip is `current`, as with the older stepper.
 */
export function parseAskTabs(lines: readonly StyledLine[], from = 0, to = lines.length - 1): AskTabs | null {
  if (!ASK_TABS_HEADER.test(lineText(lines[from]!).trim())) return null;
  const tabs: { label: string; current: boolean }[] = [];
  for (let i = from; i <= to; i++) {
    const text = lineText(lines[i]!);
    let at = i === from ? ASK_WORD.exec(text)![0].length : text.search(/\S/);
    const marked = markedColumns(lines[i]!);
    for (const label of text.slice(at).trimEnd().split(BETWEEN_TABS)) {
      // By column, not by the words: two questions may share a header.
      const found = text.indexOf(label, at);
      tabs.push({ label, current: marked.some(([start, end]) => found >= start && found < end) });
      at = found + label.length;
    }
  }
  const submit = tabs.pop();
  if (submit?.label !== "Submit" || tabs.length < 2) return null;
  const chips = tabs.map((tab) => ({ label: tab.label.replace(ANSWERED, ""), answered: ANSWERED.test(tab.label), current: tab.current }));
  if (chips.some((chip) => chip.label === "")) return null;
  // How many tabs are current is the claim rule's question (claimAskTabs).
  return { chips, submitCurrent: submit.current, to };
}

/** The hints this form's footer is made of. A narrow pane leaves some out, or wraps them onto a second row. */
const FOOTER_HINT = /^(?:\u2191\/\u2193 to navigate|\u2190\/\u2192 to switch|enter to (?:select|submit|confirm)|space to toggle|ctrl\+g to edit in .+|esc to cancel)$/u;
const POINTER_ROW = /^\s*\u276f/u;

/** Whether `footer` is this form's own: its hints and no other, `esc to cancel` last. */
function isTabbedFooter(footer: KeyHintFooter): boolean {
  const hints = footer.text.split(" \u00b7 ").map((hint) => hint.trim());
  return hints.length > 1 && hints.at(-1) === "esc to cancel" && hints.every((hint) => FOOTER_HINT.test(hint));
}

/**
 * The one claim rule of the three cards of this form (pick one, pick many, the review). The tabs at `header` are
 * read whole with `Submit` last, exactly one tab is in reverse video, the dialog's rule is the row directly above
 * them, the footer is the form's own, and one row between them carries the pointer. Anything else is not read with
 * certainty: null, and the screen goes to the readers of 4f3ad8860 (collie-4as). A plain read marks no tab, and
 * then only the review is claimed, by its own rows ({@link isReview}).
 */
export function claimAskTabs(lines: StyledLine[], texts: string[], header: number, footer: KeyHintFooter): AskTabs | null {
  let to = header;
  while (to + 1 < footer.startLine && !isBlank(texts[to + 1]!)) to++;
  const tabs = parseAskTabs(lines, header, to);
  if (tabs === null) return null;
  const marked = tabs.chips.filter((chip) => chip.current).length + Number(tabs.submitCurrent);
  if (marked === 0 && isReview(texts.slice(to + 1, footer.startLine), tabs.chips)) tabs.submitCurrent = true;
  else if (marked !== 1) return null;
  if (header < 1 || !isRuleRow(texts, header - 1)) return null;
  if (!isTabbedFooter(footer)) return null;
  let pointers = 0;
  for (let i = to + 1; i < footer.startLine; i++) if (POINTER_ROW.test(texts[i]!)) pointers++;
  return pointers === 1 ? tabs : null;
}

const REVIEW_BUTTONS = [/^\s*(?:\u276f\s*)?1\. Submit answers\s*$/u, /^\s*(?:\u276f\s*)?2\. Cancel\s*$/u] as const;

/**
 * Whether the rows between the tabs and the footer are the review's, whatever the colours say: they end on its two
 * buttons, and over them stands one `<label>:` row for each tab, in order. No question can look like that: it has
 * two options at least and its text row under them, so its rows end on a third number or higher.
 */
function isReview(body: readonly string[], chips: readonly WizardStepChip[]): boolean {
  const rows = body.filter((text) => !isBlank(text));
  if (!REVIEW_BUTTONS.every((button, k) => button.test(rows.at(k - 2) ?? ""))) return false;
  let next = 0;
  for (const text of rows.slice(0, -2)) if (next < chips.length && text.trimStart().startsWith(`${chips[next]!.label}:`)) next++;
  return next === chips.length;
}

/** The columns painted with a background, which is how the parser hands on reverse video. */
export function markedColumns(line: StyledLine): [from: number, to: number][] {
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
 * The rows [`from` ... `to`], tabs included, as a tap binds them (`expected_styled`). Two questions of one form can
 * have the same words, and then only the reverse video on the tabs says which one a key would answer (collie-9r3).
 */
export function boundTabs(lines: StyledLine[], from: number, to: number): string {
  return encodeStyledRegion(canonicalStyledLines(lines.slice(from, to + 1)));
}

/** The tab rows under `header` with their colours, or null when none of them is marked: the current tab is unknown. */
export function markedTabs(lines: StyledLine[], header: number): string | null {
  let to = header;
  while (to + 1 < lines.length && !isBlank(lineText(lines[to + 1]!))) to++;
  return lines.slice(header, to + 1).some((line) => markedColumns(line).length > 0) ? boundTabs(lines, header, to) : null;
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
