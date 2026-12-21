// A Claude Code that has updated itself right-aligns `\u2714 Update installed \u00b7 /restart to apply` on the row
// between the glyph-less Heads up notice's key row and the box (live capture on 2.1.350, 2026-12-17,
// idle pane, the box holding only the faint prompt suggestion; ADR 0109, addendum 2026-12-17). The
// notice went unread there: the key row read as a single-key prompt, no card lifted on the phone, and a
// send took the manual Send.
//
// The head's `gapToasts` lets that one toast stand where the blank row stood. So the capture reads as
// the notice (no modal, the card with keys 1, 2 and 0), and each replay of a gap row that is not that
// one right-aligned toast fails closed (`modal: "unreadable"`, no card).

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
const FIXTURE = "claude--v2350-heads-up-no-glyph-update-toast--w234.txt";
const KEYS = "  1: Learn more   2: Knew this already   0: Dismiss";
const UPDATE = "\u2714 Update installed \u00b7 /restart to apply";
const WIDTH = 234;
const IDLE = requireProfile("claude").idle;

const toLine = (text: string): StyledLine => splitLines(parseAnsi(text))[0]!;
const capture = (): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES, FIXTURE), "utf8")));

/** `text` right-aligned as Claude Code draws a toast: it ends two columns short of the box's edge, plus `shift`. */
function toast(text: string, shift = 0): string {
  return " ".repeat(WIDTH - 2 - text.length + shift) + text;
}

/** The row of the capture's head, its key row and toast row checked under it. */
function headRow(all: readonly StyledLine[]): number {
  const at = all.findIndex((line) => lineText(line).startsWith("  Heads up \u00b7 an sample"));
  expect(at).toBeGreaterThan(0);
  expect(lineText(all[at + 1]!)).toBe(KEYS);
  expect(lineText(all[at + 2]!).trimEnd()).toBe(toast(UPDATE));
  expect(lineText(all[at + 3]!).startsWith("\u2500")).toBe(true);
  return at;
}

/** The capture with its key row and toast row replaced by `rows`; the head over them and the box under them stay. */
function withGapRows(rows: readonly string[]): StyledLine[] {
  const all = capture();
  const at = headRow(all);
  return [...all.slice(0, at + 1), ...rows.map(toLine), ...all.slice(at + 3)];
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

describe("the glyph-less Heads up notice over Claude Code's update toast", () => {
  it("reads the capture free: idle, no modal, the box empty, and the notice card with keys 1, 2 and 0", () => {
    const screen = capture();
    expect(readScreen(screen, "claude", IDLE).surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const read = readOf(screen);
    expect(read.modal).toBe("none");
    expect(read.cardCount).toBe(1);
    expect(read.card?.actions).toEqual([
      { label: "Learn more", keys: ["1"] },
      { label: "Knew this already", keys: ["2"] },
      { label: "Dismiss", keys: ["0"] },
    ]);
    expect(read.card?.liveBox).toEqual({ draft: false });
    expect(read.card?.title.startsWith("Heads up \u00b7 an sample")).toBe(true);
    // The tap binds from the head row through the box's bottom edge, the toast row included.
    expect(read.card?.signature.split("\n")[2]?.trimEnd()).toBe(toast(UPDATE));
    expect(claudeAdapter.composerReady?.(screen)).toBe(true);
    expect(claudeBuildBlocks(screen).some(blockOwnsKeyboard)).toBe(false);
  });

  // Claude Code's context hint stands in the same place (live on thor-dev, 2.1.353, 2026-12-21: weld took
  // no send at all while the Heads up showed over it, collie-c1m). Each of its shapes reads as the notice.
  it("reads the notice over Claude Code's context hint, alone or before the update toast", () => {
    const hints = [
      "new task? /clear to save 822.7k tokens",
      "new task? /clear to save 95k tokens",
      "new task? /clear to save 1.2m tokens",
      `new task? /clear to save 822.7k tokens \u00b7 ${UPDATE}`,
    ];
    for (const hint of hints) {
      const read = readOf(withGapRows([KEYS, toast(hint)]));
      expect(read.modal, hint).toBe("none");
      expect(read.cardCount, hint).toBe(1);
      expect(read.card?.actions.map((action) => action.keys[0]), hint).toEqual(["1", "2", "0"]);
    }
  });

  it("reads a blank row in the toast's place as the notice too, as before", () => {
    expect(readOf(withGapRows([KEYS, ""])).cardCount).toBe(1);
  });

  // Each replay keeps the head over the rows and the box under them: unreadable, no card.
  it("fails closed over a gap row that is not the one right-aligned toast the head names", () => {
    const replays: [string, readonly string[]][] = [
      ["left-aligned toast text", [KEYS, UPDATE]],
      ["an unknown right-aligned toast", [KEYS, toast("\u2714 Something else done \u00b7 /later")]],
      ["the toast on the row over the key row", [toast(UPDATE), KEYS, ""]],
      ["two toast rows", [KEYS, toast(UPDATE), toast(UPDATE)]],
      ["the toast off the right margin", [KEYS, toast(UPDATE, -3)]],
      ["the context field, which only a starred notice stands over", [KEYS, toast("4% until auto-compact")]],
      ["the context hint left-aligned", [KEYS, "  new task? /clear to save 822.7k tokens"]],
      ["the context hint off the right margin", [KEYS, toast("new task? /clear to save 822.7k tokens", -3)]],
      ["the context hint with another tail", [KEYS, toast("new task? /clear to save 822.7k tokens or more")]],
      ["the context hint and the toast on two rows", [KEYS, toast("new task? /clear to save 822.7k tokens"), toast(UPDATE)]],
    ];
    for (const [label, rows] of replays) {
      const read = readOf(withGapRows(rows));
      expect(read.modal, label).toBe("unreadable");
      expect(read.cardCount, label).toBe(0);
    }
  });
});
