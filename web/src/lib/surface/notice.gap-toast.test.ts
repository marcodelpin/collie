// The glyph-less Heads up head (`idle.notices` with a `keyRow`, ADR 0109, addendum 2026-12-17) over the
// row Claude Code right-aligns between the key row and the box once it has updated itself
// (`\u2714 Update installed \u00b7 /restart to apply`, live capture on 2.1.350, 2026-12-17). The gap row may be
// blank or that one toast the head's `gapToasts` names, right-aligned to the box's edge; any other row
// there reads no notice.

import { describe, expect, it } from "vitest";

import { fixtureRows } from "../../test/surface-corpus";
import { findInputFrame, plainRows, rowText } from "./frame";
import { noticeCueRows, readAboveNotice } from "./notice";
import { requireProfile } from "./profile";

const IDLE = requireProfile("claude").idle;
const NOTICES = IDLE.notices ?? [];
const GAPS = IDLE.noticeGaps ?? [];
const GAP_ITEMS = IDLE.noticeGapItems ?? [];
const WIDTH = 60;
const RULE = "\u2500".repeat(WIDTH);
const KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const TIP = "  Heads up \u00b7 Something new";
const UPDATE = "\u2714 Update installed \u00b7 /restart to apply";
const FIXTURE = "claude--v2350-heads-up-no-glyph-update-toast--w234.txt";

/** `text` right-aligned as Claude Code draws a toast: it ends two columns short of the box's edge, plus `shift`. */
function toast(text: string, shift = 0): string {
  return " ".repeat(WIDTH - 2 - text.length + shift) + text;
}

/** The rows over the box, then the box: `over` starts at row 2, and its last row stands on the box's top edge. */
function screen(over: readonly string[]): ReturnType<typeof plainRows> {
  return plainRows(["\u25cf done", "", ...over, RULE, "\u276f ", RULE, "  model \u00b7 ctx 3%"]);
}

function noticeOf(rows: ReturnType<typeof plainRows>) {
  const frame = findInputFrame(rows, IDLE);
  expect(frame).not.toBeNull();
  return readAboveNotice(rows.map(rowText), frame!.top, NOTICES, GAPS, GAP_ITEMS);
}

describe("the glyph-less Heads up head over Claude Code's update toast", () => {
  it("reads the capture: keys 1, 2 and 0, and the key row and the toast row left out of the cue reads", () => {
    const rows = fixtureRows(FIXTURE);
    const notice = noticeOf(rows);
    expect(notice).not.toBeNull();
    expect(notice!.text.startsWith("Heads up \u00b7 an sample")).toBe(true);
    expect(notice!.keys).toEqual([
      { key: "1", label: "Learn more" },
      { key: "2", label: "Knew this already" },
      { key: "0", label: "Dismiss" },
    ]);
    expect(notice!.keyRowOnly).toBe(true);
    expect(notice!.gapToast).toBe(true);
    expect(notice!.last).toBe(notice!.first + 1);
    expect(notice!.end).toBe(notice!.last + 1);
    expect(rowText(rows[notice!.end]!).trim()).toBe(UPDATE);
    expect(noticeCueRows(notice!)).toEqual({ first: notice!.last, last: notice!.end });
  });

  it("reads the toast in each wording Claude Code prints after its glyph and words", () => {
    for (const text of [UPDATE, "\u2714 Update installed \u00b7 Restart to apply", "\u2714 Update installed \u00b7 Restart to update"]) {
      const notice = noticeOf(screen([TIP, KEYS, toast(text)]));
      expect(notice?.keys.map((k) => k.key), text).toEqual(["1", "2", "0"]);
      expect(notice?.gapToast, text).toBe(true);
    }
  });

  // Upstream issue 927 (Claude Code 2.1.346): the status pill, alone or joined with the hint and the toast.
  it("reads the right-aligned status pill, alone or joined, and no other tail", () => {
    const pill = "\u25ce /rc (9m)";
    const hint = "new task? /clear to save 2k tokens";
    const read = [pill, "\u25ce /loop active (9m)", "\u25ce /rc connecting\u2026", `${hint} \u00b7 ${pill}`, `${pill} \u00b7 ${hint}`];
    for (const text of read) {
      const notice = noticeOf(screen([TIP, KEYS, toast(text)]));
      expect(notice?.gapToast, text).toBe(true);
      expect(noticeCueRows(notice!), text).toEqual({ first: notice!.last, last: notice!.end });
    }
    for (const text of ["\u25ce /loop", "\u25ce /loop active (y/n)", `${pill} \u00b7 run the build`, `${pill} \u00b7 1: Yes`, `${pill} \u00b7 ${pill}`]) {
      expect(noticeOf(screen([TIP, KEYS, toast(text)])), text).toBeNull();
    }
    for (const shift of [-1, 1]) expect(noticeOf(screen([TIP, KEYS, toast(pill, shift)])), String(shift)).toBeNull();
  });

  it("keeps the blank gap row as before: only the key row leaves the cue reads", () => {
    const notice = noticeOf(screen([TIP, KEYS, ""]));
    expect(notice?.gapToast).toBeUndefined();
    expect(noticeCueRows(notice!)).toEqual({ first: notice!.last, last: notice!.last });
  });

  it("reads no notice over a gap row that is not the one right-aligned toast the head names", () => {
    const replays: [string, readonly string[]][] = [
      ["left-aligned toast text", [TIP, KEYS, UPDATE]],
      ["toast text at the two-space indent", [TIP, KEYS, `  ${UPDATE}`]],
      ["an unknown right-aligned toast", [TIP, KEYS, toast("\u2714 Something else done \u00b7 /later")]],
      ["the context field right-aligned (a starred notice's gap, not this head's)", [TIP, KEYS, toast("4% until auto-compact")]],
      ["the toast one column short of the margin", [TIP, KEYS, toast(UPDATE, -1)]],
      ["the toast one column past the margin", [TIP, KEYS, toast(UPDATE, 1)]],
      ["the toast on the row over the key row", [TIP, toast(UPDATE), KEYS, ""]],
      ["two toast rows", [TIP, KEYS, toast(UPDATE), toast(UPDATE)]],
      ["the toast, then a blank row", [TIP, KEYS, toast(UPDATE), ""]],
      ["a blank row, then the toast", [TIP, KEYS, "", toast(UPDATE)]],
      ["the toast with text before it on its row", [TIP, KEYS, toast(`some words   ${UPDATE}`)]],
    ];
    for (const [label, over] of replays) expect(noticeOf(screen(over)), label).toBeNull();
  });

  it("leaves the starred notice's reading of the update row as before", () => {
    const notice = noticeOf(screen([`\u2726 ${TIP.trim()}`, KEYS, toast(UPDATE)]));
    expect(notice?.keyRowOnly).toBeUndefined();
    expect(notice?.gapToast).toBeUndefined();
    expect(noticeCueRows(notice!)).toEqual({ first: 2, last: 4 });
  });
});
