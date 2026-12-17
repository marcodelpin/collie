// Codex review collie-a99gc-r1 (2026-12-17) on the glyph-less Heads up card: each finding's failing input,
// replayed on the card reader. The rule each one pins: a card never stands over a real dialog or menu, and
// a key from the card never reaches a draft; in doubt, no card (the Keys pad stays).
//
// With CODEX_R1_STARRED=1 the same inputs carry the starred head (U+2726 then `Heads up`), the upstream notice path,
// so the file can run on upstream v1.32.4 to tell a pre-existing behaviour from this branch's own.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { requireProfile } from "../../surface/profile";
import { readScreen } from "../../../test/surface-corpus";
import { claudeBuildBlocks } from "./index";

const STARRED = process.env.CODEX_R1_STARRED === "1";
const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const IDLE = requireProfile("claude").idle;
const OFFER = "  1: Learn more   2: Knew this already   0: Dismiss";
const VIEW_KEYS = "  1: Understood   2: Chat in main session   0: Dismiss";
const TOAST_FIXTURE = "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt";

/** A head row: glyph-less (this branch) or starred (the upstream path). */
const head = (word: string, tip: string): string => (STARRED ? `\u2726 ${word} \u00b7 ${tip}` : `  ${word} \u00b7 ${tip}`);

const toLine = (text: string): StyledLine => splitLines(parseAnsi(text))[0]!;
const capture = (name: string): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES, name), "utf8")));
const plain = (rows: readonly string[]): StyledLine[] => splitLines(parseAnsi(rows.join("\n")));

/** A plain idle pane: `above`, then a box `width` wide holding `box`, then the statusline. */
function pane(above: readonly string[], box = "\u276f ", width = 60): StyledLine[] {
  const rule = "\u2500".repeat(width);
  return plain([...above, rule, box, rule, "  model \u00b7 ctx 3%"]);
}

/** `rows` put right over the box's top edge (the first row of `all` that is a long rule) of a capture. */
function overBox(all: StyledLine[], rows: readonly string[], boxTop: number): StyledLine[] {
  return [...all.slice(0, boxTop), ...rows.map(toLine), ...all.slice(boxTop)];
}

interface Read {
  readonly modal: string;
  readonly cards: number;
}

function readOf(screen: StyledLine[]): Read {
  const modal = readScreen(screen, "claude", IDLE).surface.modal;
  return {
    // A lifted ask is no notice read either: name it, so it fails `not.toBe("none")` as any other read does.
    modal: modal === "none" || modal === "unreadable" || modal === "unknown" ? modal : "ask",
    cards: claudeBuildBlocks(screen).filter((b) => b.kind === "menu").length,
  };
}

describe(`codex collie-a99gc-r1 failing inputs (${STARRED ? "starred head" : "glyph-less head"})`, () => {
  it("control: the plain pane with the offer over an empty box lifts the card", () => {
    expect(readOf(pane(["\u25cf done", "", head("Heads up", "A tip"), OFFER, ""])).cards).toBe(1);
  });

  it("P1 above-prompt-notice.ts:70 - an offer over a box scrolled up past its draft lifts no card", () => {
    const all = capture("claude--v2331-draft-scrolled-up--w59.txt");
    const top = all.findIndex((line) => lineText(line).includes("\u2191 5 more"));
    expect(top).toBeGreaterThanOrEqual(0);
    expect(readOf(overBox(all, [head("Heads up", "A tip"), OFFER, ""], top)).cards).toBe(0);
  });

  it('P1 above-prompt-notice.ts:70 - an offer over a plain-text box holding the typed draft `Try "hello"` lifts no card', () => {
    expect(readOf(pane(["\u25cf done", "", head("Heads up", "A tip"), OFFER, ""], '\u276f Try "hello"')).cards).toBe(0);
  });

  it("P1 frame.ts:982 - a survey stacked over a notice with three continuation rows lifts no card", () => {
    const read = readOf(
      pane([
        "\u25cf done",
        "",
        "\u25cf How is the agent doing this session? (optional)",
        "  1: Bad    2: Fine    3: Good    0: Dismiss",
        "",
        head("Heads up", "Something new"),
        "  one",
        "  two",
        "  three",
        OFFER,
        "",
      ]),
    );
    expect(read.cards).toBe(0);
    expect(read.modal).not.toBe("none");
  });

  it("P1 above-prompt-notice.ts:64 - a Learn more view over the agent view's box lifts no card", () => {
    const all = capture("claude--v2-1-333-agent-view--w82.txt");
    const top = all.findIndex((line) => lineText(line).includes("Run slow-count on math1"));
    expect(top).toBeGreaterThan(0);
    expect(readOf(overBox(all, [head("Heads up", "A tip"), "", "  A short summary", "", VIEW_KEYS, ""], top)).cards).toBe(0);
  });

  it("P1 claude.json:114 - a gap row reading `Update installed` followed by a dialog's hints lifts no card", () => {
    const toast = "\u2714 Update installed \u00b7 Enter to select \u00b7 Esc to cancel";
    const gap = " ".repeat(60 - 2 - toast.length) + toast;
    expect(gap.length - gap.trimStart().length).toBeGreaterThanOrEqual(6);
    expect(readOf(pane(["\u25cf done", "", head("Heads up", "A tip"), OFFER, gap])).cards).toBe(0);
  });

  it("P1 cues.ts:595 - a Learn more body holding a search field and digit choices lifts no card", () => {
    const all = capture(TOAST_FIXTURE);
    const h = all.findIndex((line) => lineText(line).startsWith("  Heads up \u00b7 an sample"));
    const k = all.findIndex((line) => lineText(line) === VIEW_KEYS);
    expect(h).toBeGreaterThan(0);
    expect(k).toBeGreaterThan(h);
    const rows = [head("Heads up", "an sample"), "", "  Search: colors", "  1: Blue", "  2: Green", "", VIEW_KEYS];
    expect(readOf([...all.slice(0, h), ...rows.map(toLine), ...all.slice(k + 1)]).cards).toBe(0);
  });

  it("P1 cues.ts:588 - a prompt echo whose rows read as the notice lifts no card", () => {
    expect(readOf(pane(["\u25cf done", "", "\u276f Show this example", head("Heads up", "A tip"), OFFER, ""])).cards).toBe(0);
  });

  it("P2 notice.ts:378 - a head-looking fourth continuation row lifts no card", () => {
    const rows = ["\u25cf done", "", head("Heads up", "A"), head("You should know", "B"), "  one", "  two", "  three", OFFER, ""];
    expect(readOf(pane(rows)).cards).toBe(0);
  });
});
