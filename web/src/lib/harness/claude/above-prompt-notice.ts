// Claude Code's built-in "Heads up" notice (the `you-should-know` plugin, measured on 2.1.302): a
// head row, its wrapped text and one row of keys, drawn ABOVE the input box while the box keeps focus.
//
//   ✦ Heads up · With GitHub triggers, anyone who files an issue on your public repos can put text …
//     on your main PC.
//     1: Learn more   2: Knew this already   0: Dismiss
//
// Its keys act only when the box's whole value is one printed digit: the plugin fires after a moment
// and clears the box, with no Enter. So the box stays live under it, and this card is a `menu` whose
// model says so (`liveBox`): it owns no keyboard, and its buttons are the printed digits alone, in the
// printed order (ADR 0009: a key comes only from what the row prints). The shape itself is read once,
// by surface/notice.ts, the same reader the Surface and the bridge's send gate use.
//
// The session rating survey is the second shape the profile names (ADR 0109 addendum, 2026-10-19):
//
//   ● How is Claude doing this session? (optional)
//     1: Bad    2: Fine   3: Good   0: Dismiss
//
// often with the update row (`✔ Update installed · Restart to update`, or `/restart to apply` where
// Claude Code offers the command, led after an idle spell by `new task? /clear to save <n> tokens · `,
// or that hint alone, or Claude's right-aligned context field `4% until auto-compact`, 2.1.317) between
// its keys and the box. On macOS Claude Code draws the head's bullet as `⏺`, not `●`, so the head takes
// either.

import { lineText, type StyledLine } from "../../blocks";
import { canonicalStyledLines, encodeStyledRegion } from "../../styled-region";
import { noticeOver, readCuesFor } from "../../surface/cues";
import { surfaceOfScreen } from "../../surface/fold";
import { findInputFrame } from "../../surface/frame";
import type { AboveNotice } from "../../surface/notice";
import type { MenuModel } from "../menu-model";
import { extractInputDraft, inputBoxTail } from "./chrome";
import { CLAUDE_IDLE } from "./markers";

/**
 * The bridge binds a tap only to a region that ends inside the last this-many non-blank rows of its
 * fresh read (`DEFAULT_PROMPT_TAIL_LINES` in bridge/prompt-binding.ts), the footer run the profile
 * names under the box (`Frame.volatile.named`) not counted. A card whose region could not bind there
 * would only ever be refused, so it does not lift.
 */
const BRIDGE_TAIL_ROWS = 6;

/**
 * Whether the box under a notice holds a draft, read from the screen: false for an empty box, true for a
 * whole draft in view, null when the screen does not say. Null when the Surface read of the screen is not
 * `modal: "none"`, when the box is scrolled past text it does not show, and when an interior reads as the
 * placeholder by its text alone (no placeholder style or colour): a typed draft can say the same words.
 */
function readableDraft(lines: StyledLine[]): boolean | null {
  const { surface, frame } = surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows: lines, ask: null }, CLAUDE_IDLE);
  if (surface.modal !== "none" || frame === null || frame.scrolled === true) return null;
  if (frame.placeholder && !frame.anchorsHit.some((hit) => hit === "placeholder-sgr" || hit === "placeholder-fg")) return null;
  if (surface.composer === "empty") return false;
  if (surface.composer !== "draft") return null;
  return extractInputDraft(lines) === null ? null : true;
}

/** A row led by one printed key, a colon and a label: one choice of a menu that prints one per row. */
const CHOICE_ROW = /^\s*(?<key>[A-Za-z0-9]):\s*\S/u;

/**
 * Whether the nearest run of rows over the notice prints one of the notice's own keys as a choice on a
 * row of its own: Claude Code's `next:` suggestions (`1: Add a CSV test file`, `0: dismiss`, 2.1.317)
 * take the same digits in the same box, so the card's key could answer that menu. No card then, under
 * any head (codex collie-a99gc-r2, P1 cues.ts:822).
 */
function sharesKeysAbove(texts: readonly string[], notice: AboveNotice): boolean {
  let row = notice.first - 1;
  while (row >= 0 && texts[row]!.trim().length === 0) row--;
  for (; row >= 0 && texts[row]!.trim().length > 0; row--) {
    const key = CHOICE_ROW.exec(texts[row]!)?.groups?.key;
    if (key !== undefined && notice.keys.some((own) => own.key === key)) return true;
  }
  return false;
}

/** A notice found above the box: its rows, `startLine` to `endLine` inclusive, and its card. */
export interface AbovePromptNoticeRegion {
  startLine: number;
  endLine: number;
  model: MenuModel;
}

/**
 * The notice over Claude's input box, or null. Only a box whose tail is the statusline run counts, so
 * the rows the view keeps above the box are exactly the rows above the notice.
 *
 * The card's binding region (`signature`) runs from the notice's head down through the box's bottom
 * edge: the bridge's fresh read must find the box as empty as it was, so a draft typed after the card
 * was drawn refuses the tap instead of taking a digit at its end.
 */
export function detectAbovePromptNotice(lines: StyledLine[]): AbovePromptNoticeRegion | null {
  if (inputBoxTail(lines) !== "statusline") return null;
  const frame = findInputFrame(lines, CLAUDE_IDLE);
  if (frame === null) return null;
  const texts = lines.map(lineText);
  // Read as every cue read and the bridge read it: a glyph-less head whose own rows read as a dialog is no notice.
  const notice = noticeOver(texts, frame, CLAUDE_IDLE);
  if (notice === null || sharesKeysAbove(texts, notice)) return null;
  // A dialog stacked over the notice holds the keys (the bridge reads the screen `unreadable`): no card.
  if (readCuesFor(lines, frame, CLAUDE_IDLE).strength === "strong") return null;
  // The card stands only where the whole Surface read says the box has the keys: no modal of any kind
  // (another screen's box, a covered frame, a weak cue all read otherwise), and a box whose contents are
  // read, not guessed. Codex review collie-a99gc-r1.
  const draft = readableDraft(lines);
  if (draft === null) return null;
  // The footer run the profile names (Claude Code's agents panel) is not counted, from its first named
  // row down, as the bridge cuts it. A generic footer, any short run after a blank row, is counted.
  const underEnd = frame.volatile.named[0]?.row ?? texts.length;
  const rowsUnder = texts.slice(frame.bottom + 1, underEnd).filter((text) => text.trim().length > 0).length;
  if (rowsUnder >= BRIDGE_TAIL_ROWS) return null;
  // The body's rows, counted from the head row the card's lines start on; left out when there is none.
  const liveBox: NonNullable<MenuModel["liveBox"]> =
    notice.body === null ? { draft } : { draft, body: { start: notice.body.first - notice.first, end: notice.body.last - notice.first } };
  return {
    startLine: notice.first,
    endLine: notice.last,
    model: {
      title: notice.text,
      actions: notice.keys.map((key) => ({ label: key.label, keys: [key.key] })),
      nav: { upDown: false },
      signature: texts.slice(notice.first, frame.bottom + 1).join("\n"),
      // The same rows' style, checked by the bridge at the tap: the box's faint suggestion and a typed
      // draft of the same words differ only by style (codex collie-a99gc-r1, P1 :81).
      styledSignature: encodeStyledRegion(canonicalStyledLines(lines.slice(notice.first, frame.bottom + 1))),
      liveBox,
    },
  };
}
