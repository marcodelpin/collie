// The Send Protocol against the scripted fake multiplexer: the glyph-less Heads up notice's Learn more
// view (`  1: Understood   2: Chat in main session   0: Dismiss`, live captures on 2.1.350 and 2.1.351,
// 2026-12-17; ADR 0109, addendum 2026-12-17 (b)). The rig is `protocol.rig.ts`.
//
// The head's `bodyKeyRow` names that key row after a body. So the capture reads as the notice (a printed
// digit takes the notice path and writes nothing, `hello` goes on one tap), and each replay of another
// shape fails closed (`modal: "unreadable"`, the send refused, nothing written), on the probe path and on
// a verified version.

import { describe, expect, test } from "bun:test";
import { FakePane, PROBE, fixture, rig, still, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const TOAST_FIXTURE = "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt";
const KEYS = "  1: Understood   2: Chat in main session   0: Dismiss";
const UPDATE = "\u2714 Update installed \u00b7 /restart to apply";
const HEAD = "  Heads up \u00b7 pick the next step";
const BODY = ["  A short summary", "  - the first point", "    wrapped onto a second row", "  - the second point"];
const WIDTH = 234;
/** The probe path's version (provisional under the test range) and a verified one, the rig's default. */
const VERSIONS = ["2.1.350", undefined] as const;

/** `text` right-aligned as Claude Code draws a toast: it ends two columns short of the box's edge. */
function toast(text: string): string {
  return " ".repeat(WIDTH - 2 - text.length) + text;
}

/** The scripted Claude pane at the capture's width: its box rules run the whole 234 columns, so a toast can stand right-aligned over the box. */
class WidePane extends FakePane {
  override render(): string {
    return super
      .render()
      .split("\n")
      .map((row) => row.replace(/\u2500{40}/u, "\u2500".repeat(WIDTH)))
      .join("\n");
  }
}

/** The capture's rows, and the index of its head row and of its key row. */
interface CaptureRows {
  readonly rows: string[];
  readonly head: number;
  readonly keys: number;
}

/** The capture's rows, its head row and its key row found and checked. */
function captureRows(): CaptureRows {
  const rows = fixture(TOAST_FIXTURE).split("\n");
  const head = rows.findIndex((row) => row.includes("Heads up \u00b7 ") && row.includes("an sample"));
  expect(head).toBeGreaterThan(0);
  const keys = rows.findIndex((row) => row.includes("Understood") && row.includes("Chat in main session"));
  expect(keys).toBeGreaterThan(head + 3);
  expect(rows[keys + 1]).toContain(UPDATE);
  expect(rows[keys + 2]).toContain("\u2500".repeat(200));
  return { rows, head, keys };
}

/** The capture with the rows from its head down to its key row replaced by `view`; the toast row and box stay. */
function replay(view: readonly string[]): string {
  const { rows, head, keys } = captureRows();
  return [...rows.slice(0, head), ...view, ...rows.slice(keys + 1)].join("\n");
}

/** The screen fails closed: `hello` is refused on the unreadable screen and nothing reaches the pane. */
async function expectClosed(screen: string, label: string): Promise<void> {
  for (const version of VERSIONS) {
    const at = `${label} ${version ?? "verified"}`;
    const options: NonNullable<Parameters<typeof rig>[0]> = { pane: still(screen) };
    if (version !== undefined) options.version = version;
    const captured = rig(options);
    const sent = await captured.send("hello");
    expect(sent.surface?.modal, at).toBe("unreadable");
    expect(sent.receipt?.outcome, at).toBe("refused");
    expect(captured.pane.calls, at).toEqual([]);
    expect(captured.pane.keysSeen, at).toEqual([]);
  }
}

describe("the glyph-less Heads up notice's Learn more view", () => {
  test("the capture reads as the notice: 2 (Chat in main session) takes the notice path and writes nothing", async () => {
    for (const version of VERSIONS) {
      const at = `capture ${version ?? "verified"}`;
      const options = version === undefined ? {} : { version };
      const captured = rig({ pane: still(fixture(TOAST_FIXTURE)), ...options });
      const prepared = await captured.protocol.handle({ id: `learn-more-${at}`, text: "", mode: "prepare" }, { session: "main", paneId: "%1", harness: "claude" });
      expect(prepared.surface, at).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
      for (const key of ["2", "1", "0"]) {
        const digit = await captured.send(key);
        expect(digit.receipt, `${at} ${key}`).toMatchObject({ outcome: "refused", reason: "unconfirmed", keys: [] });
        expect(digit.cause, `${at} ${key}`).toBe("notice_key");
      }
      expect(captured.pane.calls, at).toEqual([]);
      expect(captured.pane.keysSeen, at).toEqual([]);
    }
  });

  test("hello goes on one tap under the view's rows, over the toast and over a blank gap row", async () => {
    for (const gap of [toast(UPDATE), ""]) {
      for (const version of VERSIONS) {
        const at = `${gap === "" ? "blank" : "toast"} ${version ?? "verified"}`;
        const options = version === undefined ? {} : { version };
        const { pane, send } = rig({ pane: new WidePane(), ...options });
        pane.over = [HEAD, "", ...BODY, "", KEYS, gap];
        const sentence = await send("hello");
        expect(sentence.receipt?.outcome, at).toBe("sent");
        expect(sentence.cause, at).toBeUndefined();
        expect(pane.transcript.at(-1), at).toBe("> hello");
        if (version !== undefined) {
          expect(pane.calls, at).toEqual([`type:${PROBE}`, "paste:hello"]);
          expect(pane.keysSeen, at).toEqual(["Backspace", "Enter"]);
        }
      }
    }
  });

  test("a body row holding a dialog cue, a fourth key, the key row with no head: refused, nothing written", async () => {
    const screens: [string, readonly string[]][] = [
      ["body row: Enter to select", [HEAD, "", "  A short summary", "  Enter to select \u00b7 Esc to cancel", "", KEYS]],
      ["body row: Esc to cancel", [HEAD, "", "  A short summary", "  Esc to cancel", "", KEYS]],
      ["a fourth key", [HEAD, "", ...BODY, "", "  1: Understood   2: Chat in main session   3: More   0: Dismiss"]],
      ["no head", ["", ...BODY, "", KEYS]],
    ];
    for (const [label, view] of screens) await expectClosed(replay(view), label);
  });
});
