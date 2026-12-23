// The glyph-less Heads up head of Claude Code 2.1.340 (`idle.notices` with a `keyRow`, ADR 0109, addendum
// 2026-12-09): read in one shape only, its key row alone left out of the cue reads.

import { describe, expect, it } from "vitest";

import { fixtureRows } from "../../test/surface-corpus";
import { findInputFrame, plainRows, rowText } from "./frame";
import { noticeCueRows, readAboveNotice } from "./notice";
import { requireProfile } from "./profile";

const IDLE = requireProfile("claude").idle;
const NOTICES = IDLE.notices ?? [];
const GAPS = IDLE.noticeGaps ?? [];
const GAP_ITEMS = IDLE.noticeGapItems ?? [];
const RULE = "\u2500".repeat(60);
const KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const TIP = "Heads up \u00b7 Something new";

/** The rows over the box, then the box: `over` starts at row 2, and its last row stands on the box's top edge. */
function screen(over: readonly string[]): ReturnType<typeof plainRows> {
  return plainRows(["\u25cf done", "", ...over, RULE, "\u276f ", RULE, "  model \u00b7 ctx 3%"]);
}

function noticeOf(rows: ReturnType<typeof plainRows>) {
  const frame = findInputFrame(rows, IDLE);
  expect(frame).not.toBeNull();
  return readAboveNotice(rows.map(rowText), frame!.top, NOTICES, GAPS, GAP_ITEMS);
}

describe("the glyph-less Heads up head (a head with a keyRow)", () => {
  it("reads the capture: its head with the first word kept, keys 1, 2 and 0, and only its key row left out of the cue reads", () => {
    const rows = fixtureRows("claude--v2340-heads-up-no-glyph--w234.txt");
    const notice = noticeOf(rows);
    expect(notice).not.toBeNull();
    expect(notice!.text.startsWith("Heads up \u00b7 an some words")).toBe(true);
    expect(notice!.keys).toEqual([
      { key: "1", label: "Learn more" },
      { key: "2", label: "Knew this already" },
      { key: "0", label: "Dismiss" },
    ]);
    expect(notice!.keyRowOnly).toBe(true);
    expect(notice!.last).toBe(notice!.first + 1);
    expect(notice!.end).toBe(notice!.last + 1);
    expect(noticeCueRows(notice!)).toEqual({ first: notice!.last, last: notice!.last });
  });

  it("reads both tag words and both spellings of the second key", () => {
    expect(noticeOf(screen([`  ${TIP}`, KEYS, ""]))?.text).toBe(TIP);
    expect(noticeOf(screen(["  You should know \u00b7 Something new", KEYS, ""]))?.text).toBe("You should know \u00b7 Something new");
    expect(noticeOf(screen([`  ${TIP}`, "  1: Learn more   2: Know this already   0: Dismiss", ""]))?.keys.map((k) => k.key)).toEqual(["1", "2", "0"]);
    expect(noticeOf(screen([`  ${TIP}`, "  wrapped on", KEYS, ""]))?.text).toBe(`${TIP} wrapped on`);
  });

  it("leaves the starred notice's rows out of the cue reads as before, head to the row over the box", () => {
    const notice = noticeOf(screen([`\u2726 ${TIP}`, KEYS, ""]));
    expect(notice?.keyRowOnly).toBeUndefined();
    expect(noticeCueRows(notice!)).toEqual({ first: 2, last: 4 });
  });

  // Review r1, P1: the indent is two literal spaces. The rows go to the reader as text, as no grid read
  // would hand it a tab.
  it("reads no head indented by a tab, a non-breaking space, or any other count of spaces", () => {
    const top = 4;
    for (const indent of ["\t\t", " \t", "\t ", "\u00a0\u00a0", " \u00a0", "", " ", "   "]) {
      const texts = ["\u25cf done", `${indent}${TIP}`, KEYS, "", RULE, "\u276f ", RULE];
      expect(readAboveNotice(texts, top, NOTICES, GAPS, GAP_ITEMS), JSON.stringify(indent)).toBeNull();
    }
    expect(readAboveNotice(["\u25cf done", `  ${TIP}`, KEYS, "", RULE, "\u276f ", RULE], top, NOTICES, GAPS, GAP_ITEMS)?.keys).toHaveLength(3);
  });

  // Review r1, P1: only the offer's own key row, on a row of its own.
  it("reads no notice with keys on the head row, another key row, another key, a wrapped key block or a body", () => {
    expect(noticeOf(screen(["  Heads up \u00b7 1: Apples   2: Pears", ""]))).toBeNull();
    expect(noticeOf(screen(["  Heads up \u00b7 1: Apples   2: Pears", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen(["  Heads up \u00b7 pick a fruit", "  1: Apples   2: Pears", ""]))).toBeNull();
    expect(noticeOf(screen([`  ${TIP}`, "  1: Learn more   2: Knew this already   3: More   0: Dismiss", ""]))).toBeNull();
    expect(noticeOf(screen([`  ${TIP}`, "  1: Learn more   2: Knew this already", "  0: Dismiss", ""]))).toBeNull();
    // The offer's own key row after a body: only the Learn more view's key row stands there (bodyKeyRow,
    // ADR 0109 addendum 2026-12-17, notice.learn-more.test.ts).
    expect(noticeOf(screen([`  ${TIP}`, "", "  An explanation", "", KEYS, ""]))).toBeNull();
    expect(noticeOf(screen([`  ${TIP}`, "  1: Apples   2: Pears", KEYS, ""]))).toBeNull();
  });

  // The shape: the key row right over one blank row and the box's top edge.
  it("reads no notice over a gap row, over two blank rows, or flush on the box", () => {
    expect(noticeOf(screen([`  ${TIP}`, KEYS, "  \u2714 Update installed \u00b7 Restart to update"]))).toBeNull();
    expect(noticeOf(screen([`  ${TIP}`, KEYS, "  \u2714 Update installed \u00b7 Restart to update", ""]))).toBeNull();
    expect(noticeOf(screen([`  ${TIP}`, KEYS, "", ""]))).toBeNull();
    expect(noticeOf(screen([`  ${TIP}`, KEYS]))).toBeNull();
  });

  it("reads no glyph-less survey, transcript question or Dismissed head", () => {
    expect(noticeOf(screen(["  Dismissed.   1: That was helpful   2: Not relevant   0: Dismiss", ""]))).toBeNull();
    expect(noticeOf(screen(["  How is Claude doing this session? (optional)", "  1: Bad    2: Fine   3: Good   0: Dismiss", ""]))).toBeNull();
  });

  // Review r1, P2: a starred notice whose text wraps onto a row that begins `  Heads up \u00b7` keeps its
  // starred head, read as before.
  it("keeps a starred head over a wrapped row that begins like a glyph-less head", () => {
    const notice = noticeOf(screen([`\u2726 Heads up \u00b7 The tip says the word`, "  Heads up \u00b7 is printed on its second row", KEYS, ""]));
    expect(notice?.first).toBe(2);
    expect(notice?.keyRowOnly).toBeUndefined();
    expect(notice?.text).toBe("Heads up \u00b7 The tip says the word Heads up \u00b7 is printed on its second row");
  });

  // Review r2, P2: an older head over the notice, a blank row between, does not hide it.
  it("reads the glyph-less head under an older survey head and a blank row", () => {
    const notice = noticeOf(screen(["\u25cf How is Claude doing this session? (optional)", "", `  ${TIP}`, "  wrapped on", KEYS, ""]));
    expect(notice?.first).toBe(4);
    expect(notice?.text).toBe(`${TIP} wrapped on`);
    expect(notice?.keys.map((k) => k.key)).toEqual(["1", "2", "0"]);
  });

  // Review r2, P2: a title that wraps onto a row that begins `  You should know \u00b7` starts at its first row.
  it("starts a wrapped title at its first head row, not at a continuation that looks like one", () => {
    const notice = noticeOf(screen(["  Heads up \u00b7 The tip is long, and its second row says", "  You should know \u00b7 as its first words", KEYS, ""]));
    expect(notice?.first).toBe(2);
    expect(notice?.text).toBe("Heads up \u00b7 The tip is long, and its second row says You should know \u00b7 as its first words");
  });

  it("reads at most three continuation rows under the head", () => {
    expect(noticeOf(screen([`  ${TIP}`, "  one", "  two", "  three", KEYS, ""]))?.first).toBe(2);
    expect(noticeOf(screen([`  ${TIP}`, "  one", "  two", "  three", "  four", KEYS, ""]))).toBeNull();
  });
});
