// The Send Protocol against the scripted fake multiplexer: part glyph-less Heads up notice (Claude Code
// 2.1.340, ADR 0109, addendum 2026-12-09). The rig is `protocol.rig.ts`.
//
// Only the notice's exact key row, right over one blank row and the box, leaves the cue reads. So each
// replay of the reviews either reads as the notice (`hello` goes, a printed digit takes the notice path
// and writes nothing) or fails closed (`modal: "unreadable"`, the send refused, nothing written), on the
// probe path of 2.1.340 and on a verified version that would paste the text straight away.

import { describe, expect, test } from "bun:test";
import { PROBE, fixture, rig, still, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const NO_GLYPH = "claude--v2340-heads-up-no-glyph--w234.txt";
const KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const HEAD = "  Heads up \u00b7 an some words an the-sample sample-words-e words an sentence sentence words the words-exampl example-so an some an an a the";
const SURVEY = "\u25cf How is Claude doing this session? (optional)";
/** The probe path's version (provisional under the test range) and a verified one, the rig's default. */
const VERSIONS = ["2.1.340", undefined] as const;

/** The capture's rows and the index of its head row. */
interface CaptureRows {
  readonly rows: string[];
  readonly head: number;
}

/** The capture's rows, its head row checked. */
function captureRows(): CaptureRows {
  const rows = fixture(NO_GLYPH).split("\n");
  const head = rows.indexOf(HEAD);
  expect(head).toBeGreaterThan(0);
  expect(rows[head + 1]).toBe(KEYS);
  expect(rows[head + 2]).toBe("");
  return { rows, head };
}

/** The capture with its head and key rows replaced by `notice`; with `first`, every row over them dropped. */
function replay(notice: readonly string[], first = false): string {
  const { rows, head } = captureRows();
  return [...(first ? [] : rows.slice(0, head)), ...notice, ...rows.slice(head + 2)].join("\n");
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

/**
 * The screen reads as the notice: free at S0, a printed digit refused with the notice cause and nothing
 * written, and `hello` sent on one tap under the same notice rows (`over`, the rows from the notice's
 * first row down to the blank row over the box, drawn by the scripted pane, since a captured screen
 * never shows the typed text).
 */
async function expectNotice(screen: string, over: readonly string[], label: string): Promise<void> {
  for (const version of VERSIONS) {
    const at = `${label} ${version ?? "verified"}`;
    const options = version === undefined ? {} : { version };
    const captured = rig({ pane: still(screen), ...options });
    const prepared = await captured.protocol.handle({ id: `no-glyph-${at}`, text: "", mode: "prepare" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(prepared.surface, at).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const digit = await captured.send("2");
    expect(digit.receipt, at).toMatchObject({ outcome: "refused", reason: "unconfirmed", keys: [] });
    expect(digit.cause, at).toBe("notice_key");
    expect(captured.pane.calls, at).toEqual([]);
    expect(captured.pane.keysSeen, at).toEqual([]);
    const { pane, send } = rig(options);
    pane.over = [...over];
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

describe("the glyph-less Heads up notice: the reviews' replays", () => {
  test("the capture reads as the notice: hello goes on one tap, 2 takes the notice path", async () => {
    await expectNotice(fixture(NO_GLYPH), [HEAD, KEYS, ""], "capture");
  });

  // Review r1, P1. Regression guards: each reads the same on the parent.
  test("other choices on or under a two-space `Heads up` row, an indent of non-breaking spaces, a quote or list prefix: refused, nothing written", async () => {
    const tip = HEAD.trim();
    const screens: [string, readonly string[]][] = [
      ["head with choices, no key row", ["  Heads up \u00b7 1: Apples   2: Pears"]],
      ["unrelated key row", ["  Heads up \u00b7 pick a fruit", "  1: Apples   2: Pears"]],
      ["nbsp indent", [`\u00a0\u00a0${tip}`, KEYS]],
      ["space and nbsp indent", [` \u00a0${tip}`, KEYS]],
      ["quote", [`> ${tip}`, KEYS]],
      ["indented quote", [`  > ${tip}`, KEYS]],
      ["list", [`- ${tip}`, KEYS]],
      ["indented list", [`  - ${tip}`, KEYS]],
    ];
    for (const [label, notice] of screens) await expectClosed(replay(notice), label);
  });

  // Review r2, P1. Regression guards.
  test("a head row with other choices, or a continuation naming a dialog's keys, over the offer's key row: refused, nothing written", async () => {
    await expectClosed(replay(["  Heads up \u00b7 1: Apples   2: Pears", KEYS]), "head with choices");
    await expectClosed(replay(["  Heads up \u00b7 pick a fruit", "  Enter to select \u00b7 Esc to cancel", KEYS]), "enter/esc continuation");
  });

  // Review r2, P2: an older survey head and a blank row over the notice.
  test("the notice under an older survey head and a blank row reads as the notice", async () => {
    const notice = [SURVEY, "", HEAD, KEYS];
    await expectNotice(replay(notice), [...notice, ""], "survey over the notice");
  });

  // Review r2, P2: a title that wraps onto a row that begins `  You should know \u00b7`.
  test("a wrapped title reads as the notice", async () => {
    const notice = ["  Heads up \u00b7 The tip is long, and its second row says", "  You should know \u00b7 as its first words", KEYS];
    await expectNotice(replay(notice), [...notice, ""], "wrapped title");
  });

  // Review r3, P1: an indented `Project picker        Esc` continuation, which the no-frame reader reads
  // as a panel's title. A framed read does not count that shape over a live box (the parent sends on the
  // same rows with no key row under them), so the glyph-less head's own rows are also held to the
  // no-frame reader: strong there, and no notice is read.
  test("an indented `Project picker        Esc` continuation, with and without an older survey head over it: refused, nothing written", async () => {
    const picker = ["  Heads up \u00b7 pick a project", "  Project picker        Esc", KEYS];
    await expectClosed(replay([SURVEY, "", ...picker]), "project picker under the survey");
    await expectClosed(replay(picker), "project picker");
  });

  // Review r3, P1: the replays on the first visible row, where no row stands over the notice.
  test("a cue on the head or a continuation on the first visible row: refused, nothing written", async () => {
    await expectClosed(replay(["  Heads up \u00b7 1: Apples   2: Pears", KEYS], true), "head with choices, first row");
    await expectClosed(replay(["  Heads up \u00b7 pick a fruit", "  Enter to select \u00b7 Esc to cancel", KEYS], true), "enter/esc continuation, first row");
    await expectClosed(replay(["  Heads up \u00b7 pick a project", "  Project picker        Esc", KEYS], true), "project picker, first row");
  });

  // Review r3, P2: tip text that says `set up to use`, on the head and on a continuation.
  test("a tip that says `set up to use` reads as the notice", async () => {
    const tip = "Your project is set up to use the old cache.";
    for (const notice of [[`  Heads up \u00b7 ${tip}`, KEYS], [HEAD, `  ${tip}`, KEYS]]) {
      await expectNotice(replay(notice), [...notice, ""], JSON.stringify(notice[0]));
    }
  });
});
