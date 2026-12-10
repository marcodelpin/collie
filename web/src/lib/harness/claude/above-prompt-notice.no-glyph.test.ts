// Claude Code 2.1.340 draws the Heads up head with no `\u2726` glyph, indented by two spaces like its key row
// (live capture, 2026-12-09, idle pane, empty box; ADR 0109, addendum 2026-12-09). The head went unread,
// so the key row read as a single-key prompt: the screen folded `modal: "unreadable"` and every send
// took the manual Send.
//
// The fix leaves the notice's exact key row out of the cue reads and nothing else, and only where it
// stands right over one blank row and the box. Every other row of the screen, the head included, is
// read as it was. So each replay below either reads as the notice (no modal, the card with keys 1, 2
// and 0) or fails closed (`modal: "unreadable"`, no card). A card never lifts over a dialog cue.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { requireProfile } from "../../surface/profile";
import { readScreen } from "../../../test/surface-corpus";
import { blockOwnsKeyboard } from "../dialog-contract";
import type { MenuModel } from "../menu-model";
import { claudeAdapter, claudeBuildBlocks } from "./index";

const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const NO_GLYPH = "claude--v2340-heads-up-no-glyph--w234.txt";
const KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const HEAD = "  Heads up \u00b7 an some words an the-sample sample-words-e words an sentence sentence words the words-exampl example-so an some an an a the";
const SURVEY = "\u25cf How is Claude doing this session? (optional)";
const IDLE = requireProfile("claude").idle;

const toLine = (text: string): StyledLine => splitLines(parseAnsi(text))[0]!;
const capture = (): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES, NO_GLYPH), "utf8")));

/** The row of the capture's head. */
function headRow(all: readonly StyledLine[]): number {
  const at = all.findIndex((line) => lineText(line) === HEAD);
  expect(at).toBeGreaterThan(0);
  expect(lineText(all[at + 1]!)).toBe(KEYS);
  return at;
}

/** The capture with its head and key rows replaced by `rows`; the blank row and the box stay under them. */
function withNoticeRows(rows: readonly string[]): StyledLine[] {
  const all = capture();
  const at = headRow(all);
  return [...all.slice(0, at), ...rows.map(toLine), ...all.slice(at + 2)];
}

/** {@link withNoticeRows} with every row over `rows` dropped: the notice on the first visible row. */
function onFirstRow(rows: readonly string[]): StyledLine[] {
  const all = capture();
  return [...rows.map(toLine), ...all.slice(headRow(all) + 2)];
}

interface Read {
  readonly modal: string;
  readonly card: MenuModel | null;
  readonly cardCount: number;
}

function readOf(screen: StyledLine[]): Read {
  const read = readScreen(screen, "claude", IDLE).surface.modal;
  // A lifted ask is no notice read either: name it, so it fails both expectations below.
  const modal = read === "none" || read === "unreadable" || read === "unknown" ? read : "ask";
  const cards = claudeBuildBlocks(screen).flatMap((b) => (b.kind === "menu" ? [b.menu] : []));
  return { modal, card: cards[0] ?? null, cardCount: cards.length };
}

/** The screen reads as the notice: no modal, the box free, one card with the printed keys in order. */
function expectNotice(screen: StyledLine[], label: string): MenuModel {
  const read = readOf(screen);
  expect(read.modal, label).toBe("none");
  expect(read.cardCount, label).toBe(1);
  expect(read.card?.actions, label).toEqual([
    { label: "Learn more", keys: ["1"] },
    { label: "Knew this already", keys: ["2"] },
    { label: "Dismiss", keys: ["0"] },
  ]);
  expect(read.card?.liveBox, label).toEqual({ draft: false });
  expect(claudeAdapter.composerReady?.(screen), label).toBe(true);
  return read.card!;
}

/** The screen fails closed: unreadable, and no card at all. */
function expectClosed(screen: StyledLine[], label: string): void {
  const read = readOf(screen);
  expect(read.modal, label).toBe("unreadable");
  expect(read.cardCount, label).toBe(0);
}

describe("the glyph-less Heads up notice of Claude Code 2.1.340", () => {
  it("reads the capture free: idle, no modal, the box empty, and the notice card with keys 1, 2 and 0", () => {
    const screen = capture();
    expect(readScreen(screen, "claude", IDLE).surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const card = expectNotice(screen, "capture");
    expect(card.title).toBe(HEAD.trim());
    expect(card.signature.startsWith(HEAD)).toBe(true);
    expect(claudeBuildBlocks(screen).some(blockOwnsKeyboard)).toBe(false);
  });

  // Review r1, P1: other choices on a `Heads up` row, or on a row of their own, are no notice's keys.
  // Regression guards: these read the same on the parent.
  it("keeps other choices on or under a two-space `Heads up` row a modal: unreadable, no card", () => {
    for (const rows of [["  Heads up \u00b7 1: Apples   2: Pears"], ["  Heads up \u00b7 pick a fruit", "  1: Apples   2: Pears"]]) {
      expectClosed(withNoticeRows(rows), JSON.stringify(rows));
    }
  });

  // Review r1, P1: the indent is two literal spaces, and a quote or a list marker makes no head; the
  // captured key row under such a row is then a single-key prompt. Regression guards.
  it("reads no notice under a head indented by a non-breaking space or carrying a quote or list prefix", () => {
    const tip = HEAD.trim();
    for (const head of [`\u00a0\u00a0${tip}`, ` \u00a0${tip}`, `> ${tip}`, `  > ${tip}`, `- ${tip}`, `  - ${tip}`, `  * ${tip}`]) {
      expectClosed(withNoticeRows([head, KEYS]), JSON.stringify(head));
    }
  });

  // Review r2, P1: a head row that carries other choices, or a continuation that names a dialog's keys,
  // over the offer's own key row. Only the key row leaves the cue reads, so that cue is read: the screen
  // stays unreadable. Regression guards.
  it("keeps a cue on the head row or a continuation row a modal: unreadable, no card", () => {
    for (const rows of [
      ["  Heads up \u00b7 1: Apples   2: Pears", KEYS],
      ["  Heads up \u00b7 pick a fruit", "  Enter to select \u00b7 Esc to cancel", KEYS],
    ]) {
      expectClosed(withNoticeRows(rows), JSON.stringify(rows));
    }
  });

  // Review r2, P2: the survey's head and a blank row over the notice do not hide it.
  it("reads the notice under an older survey head and a blank row", () => {
    const card = expectNotice(withNoticeRows([SURVEY, "", HEAD, KEYS]), "survey over the notice");
    expect(card.title).toBe(HEAD.trim());
  });

  // Review r2, P2: a title that wraps onto a row that begins `  You should know \u00b7` starts at its own first
  // row, so the card's title and its binding region keep that row.
  it("starts a wrapped title at its first head row: the title and the binding region keep it", () => {
    const cardOf = (first: string): MenuModel => expectNotice(withNoticeRows([first, "  You should know \u00b7 as its first words", KEYS]), first);
    const one = cardOf("  Heads up \u00b7 The tip is long, and its second row says");
    expect(one.title).toBe("Heads up \u00b7 The tip is long, and its second row says You should know \u00b7 as its first words");
    expect(one.signature.startsWith("  Heads up \u00b7 The tip is long")).toBe(true);
    expect(cardOf("  Heads up \u00b7 Another tip, whose second row says").signature).not.toBe(one.signature);
  });

  // Review r3, P1: with the survey head and a blank row over it, a continuation that reads as a panel's
  // dismiss header is a cue of its own. Regression guard.
  it("keeps an indented `Project picker        Esc` continuation a modal: unreadable, no card", () => {
    expectClosed(withNoticeRows([SURVEY, "", "  Heads up \u00b7 pick a project", "  Project picker        Esc", KEYS]), "project picker");
    expectClosed(withNoticeRows(["  Heads up \u00b7 pick a project", "  Project picker        Esc", KEYS]), "project picker, no survey");
  });

  // Review r3, P1: the same replays with the notice on the first visible row, where no row stands over it.
  it("keeps a cue on the head or a continuation a modal on the first visible row; the plain notice still reads there", () => {
    for (const rows of [
      ["  Heads up \u00b7 1: Apples   2: Pears", KEYS],
      ["  Heads up \u00b7 pick a fruit", "  Enter to select \u00b7 Esc to cancel", KEYS],
      ["  Heads up \u00b7 pick a project", "  Project picker        Esc", KEYS],
    ]) {
      expectClosed(onFirstRow(rows), JSON.stringify(rows));
    }
    expectNotice(onFirstRow([HEAD, KEYS]), "plain notice on the first row");
  });

  // Review r3, P2: tip text with `up to use` in it is prose; on the head and on a continuation the
  // notice still reads and the card lifts.
  it("reads a tip that says `set up to use` as the notice, on the head and on a continuation", () => {
    const tip = "Your project is set up to use the old cache.";
    expectNotice(withNoticeRows([`  Heads up \u00b7 ${tip}`, KEYS]), "head");
    expectNotice(withNoticeRows([HEAD, `  ${tip}`, KEYS]), "continuation");
  });

  // The exact shape only: the key row right over one blank row and the box. Any other shape reads as
  // the parent read it, so the key row stays a single-key prompt. Regression guards.
  it("reads no notice off any other shape: a gap row, two blank rows, another key row, a wrapped key block", () => {
    const all = capture();
    const at = headRow(all);
    const box = at + 3;
    expectClosed([...all.slice(0, box - 1), toLine("  \u2714 Update installed \u00b7 Restart to update"), ...all.slice(box)], "gap row");
    expectClosed([...all.slice(0, box), toLine(""), ...all.slice(box)], "two blank rows");
    expectClosed(withNoticeRows([HEAD, "  1: Learn more   2: Knew this already   3: More   0: Dismiss"]), "another key");
    expectClosed(withNoticeRows([HEAD, "  1: Learn more   2: Knew this already", "  0: Dismiss"]), "wrapped keys");
  });
});
