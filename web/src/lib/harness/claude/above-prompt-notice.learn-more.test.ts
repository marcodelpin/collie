// Pressing `1` (Learn more) on the glyph-less Heads up notice makes Claude Code 2.1.350 and 2.1.351 draw
// its Learn more view: the same head, a blank row, a body, a blank row, then `  1: Understood   2: Chat
// in main session   0: Dismiss` over the gap row (the update toast at 2.1.350, a blank row at 2.1.351,
// a turn running) and the box (live captures, 2026-12-17; ADR 0109, addendum 2026-12-17 (b)). No card
// stood over that view, so the phone could not press Chat in main session from a card.
//
// The head's `bodyKeyRow` names that key row. So each capture reads as the notice (no modal, the card
// with keys 1, 2 and 0), and each replay of another shape fails closed (no card, the screen not free).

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
const TOAST_FIXTURE = "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt";
const BLANK_FIXTURE = "claude--v2351-heads-up-no-glyph-learn-more--w234.txt";
const KEYS = "  1: Understood   2: Chat in main session   0: Dismiss";
const IDLE = requireProfile("claude").idle;
const ACTIONS = [
  { label: "Understood", keys: ["1"] },
  { label: "Chat in main session", keys: ["2"] },
  { label: "Dismiss", keys: ["0"] },
];

const toLine = (text: string): StyledLine => splitLines(parseAnsi(text))[0]!;
const capture = (name: string): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES, name), "utf8")));

/** The toast capture's view: its head row and its key row. */
interface ViewRows {
  readonly head: number;
  readonly keys: number;
}

/** The rows of the toast capture's view: its head row, its key row (two rows under its last body row), checked. */
function viewRows(all: readonly StyledLine[]): ViewRows {
  const head = all.findIndex((line) => lineText(line).startsWith("  Heads up \u00b7 an sample"));
  expect(head).toBeGreaterThan(0);
  expect(lineText(all[head + 1]!).trim()).toBe("");
  const keys = all.findIndex((line) => lineText(line) === KEYS);
  expect(keys).toBeGreaterThan(head + 3);
  expect(lineText(all[keys - 1]!).trim()).toBe("");
  return { head, keys };
}

/** The toast capture with the rows from its head down to its key row replaced by `rows`; the gap row and box stay. */
function withView(rows: readonly string[]): StyledLine[] {
  const all = capture(TOAST_FIXTURE);
  const { head, keys } = viewRows(all);
  return [...all.slice(0, head), ...rows.map(toLine), ...all.slice(keys + 1)];
}

/** The toast capture with only its body rows replaced by `body`. */
function withBody(body: readonly string[]): StyledLine[] {
  const all = capture(TOAST_FIXTURE);
  const { head, keys } = viewRows(all);
  return [...all.slice(0, head + 2), ...body.map(toLine), ...all.slice(keys - 1)];
}

interface Read {
  readonly modal: string;
  readonly card: MenuModel | null;
  readonly cardCount: number;
}

function readOf(screen: StyledLine[]): Read {
  const read = readScreen(screen, "claude", IDLE).surface.modal;
  // A lifted ask is no notice read either: name it, so it fails the expectations below.
  const modal = read === "none" || read === "unreadable" || read === "unknown" ? read : "ask";
  const cards = claudeBuildBlocks(screen).flatMap((b) => (b.kind === "menu" ? [b.menu] : []));
  return { modal, card: cards[0] ?? null, cardCount: cards.length };
}

describe("the glyph-less Heads up notice's Learn more view", () => {
  it("reads the 2.1.350 capture free: idle, no modal, the box empty, and the card with keys 1, 2 and 0 and the body", () => {
    const screen = capture(TOAST_FIXTURE);
    expect(readScreen(screen, "claude", IDLE).surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const read = readOf(screen);
    expect(read.modal).toBe("none");
    expect(read.cardCount).toBe(1);
    expect(read.card?.actions).toEqual(ACTIONS);
    expect(read.card?.title.startsWith("Heads up \u00b7 an sample the")).toBe(true);
    // The body's seven rows, counted from the head row: the head, a blank row, then the body.
    expect(read.card?.liveBox).toEqual({ draft: false, body: { start: 2, end: 8 } });
    expect(claudeAdapter.composerReady?.(screen)).toBe(true);
    expect(claudeBuildBlocks(screen).some(blockOwnsKeyboard)).toBe(false);
  });

  it("reads the 2.1.351 capture, a turn running: no modal, the box empty, and the same card", () => {
    const screen = capture(BLANK_FIXTURE);
    expect(readScreen(screen, "claude", IDLE).surface).toMatchObject({ turn: "running", modal: "none", composer: "empty" });
    const read = readOf(screen);
    expect(read.modal).toBe("none");
    expect(read.cardCount).toBe(1);
    expect(read.card?.actions).toEqual(ACTIONS);
    expect(read.card?.liveBox).toEqual({ draft: false, body: { start: 2, end: 7 } });
    expect(claudeBuildBlocks(screen).some(blockOwnsKeyboard)).toBe(false);
  });

  // Each replay keeps the transcript over the view and the gap row and box under it: no card, not free.
  it("fails closed on a body row holding a dialog cue, a fourth key, or the key row with no head over it", () => {
    const replays: [string, StyledLine[]][] = [
      ["body row: Enter to select", withBody(["  A short summary", "  Enter to select \u00b7 Esc to cancel"])],
      ["body row: Esc to cancel", withBody(["  A short summary", "  Esc to cancel"])],
      ["body row: arrows and Enter", withBody(["  - a point", "  \u2191/\u2193 to navigate \u00b7 Enter to select"])],
      ["a fourth key", withView(["  Heads up \u00b7 Something new", "", "  A short summary", "", "  1: Understood   2: Chat in main session   3: More   0: Dismiss"])],
      ["no head", withView(["", "  A short summary", "  - a point", "", KEYS])],
      ["no head, the body under an answer", withView(["\u25cf Some answer", "", "  A short summary", "", KEYS])],
    ];
    for (const [label, screen] of replays) {
      const read = readOf(screen);
      expect(read.cardCount, label).toBe(0);
      expect(read.modal, label).not.toBe("none");
    }
  });

  it("reads the same view with a plain body in the capture as the notice, as the replays' control", () => {
    const read = readOf(withBody(["  A short summary", "  - a point"]));
    expect(read.modal).toBe("none");
    expect(read.card?.actions).toEqual(ACTIONS);
  });
});
