// The glyph-less Heads up head's Learn more view (`idle.notices` with a `bodyKeyRow`, ADR 0109, addendum
// 2026-12-17 (b)). After `1` (Learn more), Claude Code 2.1.350 and 2.1.351 draw the same head, a blank
// row, a body, a blank row, then `  1: Understood   2: Chat in main session   0: Dismiss` over the gap row
// and the box (live captures, 2026-12-17). Read in that one shape only; any other reads no notice.

import { describe, expect, it } from "vitest";

import { fixtureRows } from "../../test/surface-corpus";
import { noticeOver } from "./cues";
import { findInputFrame, plainRows, rowText } from "./frame";
import { noticeCueRows, readAboveNotice } from "./notice";
import { requireProfile } from "./profile";

const IDLE = requireProfile("claude").idle;
const NOTICES = IDLE.notices ?? [];
const GAPS = IDLE.noticeGaps ?? [];
const GAP_ITEMS = IDLE.noticeGapItems ?? [];
const RULE = "\u2500".repeat(60);
const KEYS = "  1: Understood   2: Chat in main session   0: Dismiss";
const OFFER_KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const TIP = "  Heads up \u00b7 Something new";
const BODY = ["  A short summary", "  - the first point", "    wrapped onto a second row", "  - the second point"];
const TOAST_FIXTURE = "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt";
const BLANK_FIXTURE = "claude--v2351-heads-up-no-glyph-learn-more--w234.txt";
const LEARN_MORE_KEYS = [
  { key: "1", label: "Understood" },
  { key: "2", label: "Chat in main session" },
  { key: "0", label: "Dismiss" },
];

/** The rows over the box, then the box: `over` starts at row 2, and its last row stands on the box's top edge. */
function screen(over: readonly string[]): ReturnType<typeof plainRows> {
  return plainRows(["\u25cf done", "", ...over, RULE, "\u276f ", RULE, "  model \u00b7 ctx 3%"]);
}

function noticeOf(rows: ReturnType<typeof plainRows>) {
  const frame = findInputFrame(rows, IDLE);
  expect(frame).not.toBeNull();
  return readAboveNotice(rows.map(rowText), frame!.top, NOTICES, GAPS, GAP_ITEMS);
}

/** The notice as every cue read takes it: null where the head, continuation or body rows hold a strong dialog cue. */
function cueNoticeOf(rows: ReturnType<typeof plainRows>) {
  return noticeOver(rows.map(rowText), findInputFrame(rows, IDLE), IDLE);
}

describe("the glyph-less Heads up head's Learn more view (a head with a bodyKeyRow)", () => {
  it("reads both captures: keys 1, 2 and 0, the body rows, and only the key row (and the toast) left out of the cue reads", () => {
    for (const [fixture, toast] of [
      [TOAST_FIXTURE, true],
      [BLANK_FIXTURE, false],
    ] as const) {
      const rows = fixtureRows(fixture);
      const notice = cueNoticeOf(rows);
      expect(notice, fixture).not.toBeNull();
      expect(notice!.text.startsWith("Heads up \u00b7 an sample"), fixture).toBe(true);
      expect(notice!.keys, fixture).toEqual(LEARN_MORE_KEYS);
      expect(notice!.keyRowOnly, fixture).toBe(true);
      expect(rowText(rows[notice!.last]!), fixture).toBe(KEYS);
      expect(notice!.end, fixture).toBe(notice!.last + 1);
      // The head, a blank row, the body, a blank row, the key row.
      expect(notice!.body!.first, fixture).toBe(notice!.first + 2);
      expect(notice!.body!.last, fixture).toBe(notice!.last - 2);
      expect(notice!.gapToast === true, fixture).toBe(toast);
      expect(noticeCueRows(notice!), fixture).toEqual({ first: notice!.last, last: toast ? notice!.end : notice!.last });
    }
  });

  it("reads the view's shape over a blank gap row, a wrapped head and a body of one to seven rows", () => {
    const notice = noticeOf(screen([TIP, "", ...BODY, "", KEYS, ""]));
    expect(notice?.keys).toEqual(LEARN_MORE_KEYS);
    expect(notice?.text).toBe("Heads up \u00b7 Something new");
    expect(notice?.body).toEqual({ first: 4, last: 7 });
    expect(noticeOf(screen([TIP, "  wrapped on", "", ...BODY, "", KEYS, ""]))?.text).toBe("Heads up \u00b7 Something new wrapped on");
    expect(noticeOf(screen([TIP, "", "  one row", "", KEYS, ""]))?.body).toEqual({ first: 4, last: 4 });
    const seven = Array.from({ length: 7 }, (_, i) => `  - point ${String(i + 1)}`);
    expect(noticeOf(screen([TIP, "", ...seven, "", KEYS, ""]))?.keys).toHaveLength(3);
  });

  it("keeps the offer's own shape: its key row with no body, never after one", () => {
    expect(noticeOf(screen([TIP, OFFER_KEYS, ""]))?.keys.map((k) => k.label)).toEqual(["Learn more", "Knew this already", "Dismiss"]);
    expect(noticeOf(screen([TIP, "", ...BODY, "", OFFER_KEYS, ""]))).toBeNull();
    // The view's key row needs its body: right under the head it reads no notice.
    expect(noticeOf(screen([TIP, KEYS, ""]))).toBeNull();
  });

  it("reads no notice with a fourth key, a wrapped key row, or the key row with no head over it", () => {
    expect(noticeOf(screen([TIP, "", ...BODY, "", "  1: Understood   2: Chat in main session   3: More   0: Dismiss", ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", ...BODY, "", "  1: Understood   2: Chat in main session", "  0: Dismiss", ""]))).toBeNull();
    expect(noticeOf(screen(["", ...BODY, "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([...BODY, "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen(["\u25cf Some answer", "", KEYS, ""]))).toBeNull();
  });

  it("reads no notice when a blank row around the body is missing or doubled, or the body breaks its rules", () => {
    expect(noticeOf(screen([TIP, ...BODY, "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", ...BODY, KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", "", ...BODY, "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", ...BODY, "", "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", "  first part", "", "  second part", "", KEYS, ""]))).toBeNull();
    const eight = Array.from({ length: 8 }, (_, i) => `  - point ${String(i + 1)}`);
    expect(noticeOf(screen([TIP, "", ...eight, "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", "  a row", "\u25cf an answer row", "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", "  a row", OFFER_KEYS, "", KEYS, ""]))).toBeNull();
  });

  it("reads no notice over any gap row but a blank one or the head's toast, as the offer", () => {
    expect(noticeOf(screen([TIP, "", ...BODY, "", KEYS, "  \u2714 Update installed \u00b7 /restart to apply"]))).toBeNull();
    expect(noticeOf(screen([TIP, "", ...BODY, "", KEYS, "", ""]))).toBeNull();
    expect(noticeOf(screen([TIP, "", ...BODY, "", KEYS]))).toBeNull();
  });

  // The body rows keep every cue they raise: a dialog's key hint there is no notice to any cue read.
  it("reads no notice where a body row holds a dialog cue", () => {
    for (const cue of ["  Enter to select \u00b7 Esc to cancel", "  Esc to cancel", "  \u2191/\u2193 to navigate \u00b7 Enter to select"]) {
      const rows = screen([TIP, "", "  A short summary", cue, "", KEYS, ""]);
      expect(cueNoticeOf(rows), cue).toBeNull();
    }
    expect(cueNoticeOf(screen([TIP, "", ...BODY, "", KEYS, ""]))?.keys).toHaveLength(3);
  });
});
