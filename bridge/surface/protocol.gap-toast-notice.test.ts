// The Send Protocol against the scripted fake multiplexer: the glyph-less Heads up notice over Claude
// Code's right-aligned update toast (`\u2714 Update installed \u00b7 /restart to apply`, live capture on 2.1.350,
// 2026-12-17; ADR 0109, addendum 2026-12-17). The rig is `protocol.rig.ts`.
//
// The gap row between the notice's key row and the box may be blank or that one toast, right-aligned to
// the box's edge. So the capture reads as the notice (`hello` goes on one tap, a printed digit takes the
// notice path and writes nothing), and each replay of any other gap row fails closed (`modal:
// "unreadable"`, the send refused, nothing written), on the probe path and on a verified version.

import { describe, expect, test } from "bun:test";
import { FakePane, PROBE, fixture, rig, still, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const FIXTURE = "claude--v2350-heads-up-no-glyph-update-toast--w234.txt";
const KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const UPDATE = "\u2714 Update installed \u00b7 /restart to apply";
const HEAD = "  Heads up \u00b7 pick the next step";
const WIDTH = 234;
/** The probe path's version (provisional under the test range) and a verified one, the rig's default. */
const VERSIONS = ["2.1.350", undefined] as const;

/** `text` right-aligned as Claude Code draws a toast: it ends two columns short of the box's edge, plus `shift`. */
function toast(text: string, shift = 0): string {
  return " ".repeat(WIDTH - 2 - text.length + shift) + text;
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

/** The capture's rows and the index of its head row. */
interface CaptureRows {
  readonly rows: string[];
  readonly head: number;
}

/** The capture's rows, its head row found, with the key row, the toast row and the box's top edge checked under it. */
function captureRows(): CaptureRows {
  const rows = fixture(FIXTURE).split("\n");
  const head = rows.findIndex((row) => row.includes("Heads up \u00b7 ") && row.includes("an sample"));
  expect(head).toBeGreaterThan(0);
  expect(rows[head + 1]).toContain("Learn more");
  expect(rows[head + 2]).toContain(UPDATE);
  // The box's top edge, titled with the session's name as Claude Code draws it.
  expect(rows[head + 3]).toContain("\u2500".repeat(200));
  return { rows, head };
}

/** The capture with its key row and toast row replaced by `gap`; the head over them and the box under them stay. */
function replay(gap: readonly string[]): string {
  const { rows, head } = captureRows();
  return [...rows.slice(0, head + 1), ...gap, ...rows.slice(head + 3)].join("\n");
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

describe("the glyph-less Heads up notice over the update toast", () => {
  test("the capture reads as the notice: 1 takes the notice path and writes nothing, hello goes on one tap", async () => {
    for (const version of VERSIONS) {
      const at = `capture ${version ?? "verified"}`;
      const options = version === undefined ? {} : { version };
      const captured = rig({ pane: still(fixture(FIXTURE)), ...options });
      const prepared = await captured.protocol.handle({ id: `gap-toast-${at}`, text: "", mode: "prepare" }, { session: "main", paneId: "%1", harness: "claude" });
      expect(prepared.surface, at).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
      const digit = await captured.send("1");
      expect(digit.receipt, at).toMatchObject({ outcome: "refused", reason: "unconfirmed", keys: [] });
      expect(digit.cause, at).toBe("notice_key");
      expect(captured.pane.calls, at).toEqual([]);
      expect(captured.pane.keysSeen, at).toEqual([]);

      // The same notice rows over a live scripted box, which shows the typed text.
      const { pane, send } = rig({ pane: new WidePane(), ...options });
      pane.over = [HEAD, KEYS, toast(UPDATE)];
      const sentence = await send("hello");
      expect(sentence.receipt?.outcome, at).toBe("sent");
      expect(sentence.cause, at).toBeUndefined();
      expect(pane.transcript.at(-1), at).toBe("> hello");
      if (version !== undefined) {
        expect(pane.calls, at).toEqual([`type:${PROBE}`, "paste:hello"]);
        expect(pane.keysSeen, at).toEqual(["Backspace", "Enter"]);
      }
    }
  });

  test("a gap row that is not the one right-aligned toast the head names: refused, nothing written", async () => {
    const screens: [string, readonly string[]][] = [
      ["left-aligned toast text", [KEYS, UPDATE]],
      ["an unknown right-aligned toast", [KEYS, toast("\u2714 Something else done \u00b7 /later")]],
      ["the toast on the row over the key row", [toast(UPDATE), KEYS, ""]],
      ["two toast rows", [KEYS, toast(UPDATE), toast(UPDATE)]],
    ];
    for (const [label, gap] of screens) await expectClosed(replay(gap), label);
  });
});
