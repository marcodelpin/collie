// Codex review collie-a99gc-r2 (2026-12-17, P1 cues.ts:822) on the Heads up card: a menu of one digit choice
// per row (Claude Code's `next:` suggestions) over the notice takes the same digits the card would send, so
// the card does not lift, whatever glyph its head has.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { claudeBuildBlocks } from "./index";

const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const OFFER = "  1: Learn more   2: Knew this already   0: Dismiss";
const PLAIN_HEAD = "  Heads up \u00b7 A tip";
const STAR_HEAD = "\u2726 Heads up \u00b7 A tip";

const toLines = (rows: readonly string[]): StyledLine[] => splitLines(parseAnsi(rows.join("\n")));

/** A plain idle pane: `above`, then an empty box, then the statusline. */
function pane(above: readonly string[]): StyledLine[] {
  const rule = "\u2500".repeat(60);
  return toLines([...above, rule, "\u276f ", rule, "  model \u00b7 ctx 3%"]);
}

const cardsOf = (screen: StyledLine[]): number => claudeBuildBlocks(screen).filter((b) => b.kind === "menu").length;

describe("codex collie-a99gc-r2, cues.ts:822: a menu of one digit choice per row over the notice", () => {
  /** `rows` put right over the box's top edge of the `next:` capture. */
  function overNextSteps(rows: readonly string[]): StyledLine[] {
    const all = splitLines(parseAnsi(readFileSync(join(PANES, "claude--v2317-next-steps-suggestions-empty-box--w100.txt"), "utf8")));
    const prompt = all.findLastIndex((line) => lineText(line).startsWith("\u276f"));
    expect(prompt).toBeGreaterThan(1);
    expect(lineText(all[prompt - 1]!)).toMatch(/^\u2500{20}/u);
    return [...all.slice(0, prompt - 1), ...toLines(rows), ...all.slice(prompt - 1)];
  }

  for (const [name, head] of [["glyph-less", PLAIN_HEAD], ["starred", STAR_HEAD]] as const) {
    it(`the offer under the next: menu lifts no card, with the ${name} head`, () => {
      const screen = overNextSteps([head, OFFER, ""]);
      expect(screen.map(lineText).some((text) => text.startsWith("  1: Add a CSV test file"))).toBe(true);
      expect(cardsOf(screen)).toBe(0);
    });

    it(`the offer under a plain answer lifts its card, with the ${name} head`, () => {
      expect(cardsOf(pane(["\u25cf Two steps are left:", "  - the first", "  - the second", "", head, OFFER, ""]))).toBe(1);
    });
  }
});
