import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";
import { DIALOG_CONTRACT } from "../dialog-contract";
import { stripSgr } from "../../surface/plain";

// Which question of a form with several questions a card stands for (collie-4as, codex s1-r1 and s2-r1). Two tabs
// may ask the same words with the same options; only the reverse video on the tab row tells them apart, and the
// checks on that row tell an open question from the review. A read that cannot say which tab is current offers no
// card for a question, and every key binds to the tab row as well as to the question.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (state: string): string => readFileSync(join(PANES_DIR, `claude--v2-1-353-ask-several-${state}--w120.txt`), "utf8");
const blocksOf = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" });
const QUESTION_CARDS = new Set(["prompt-select", "multi-select", "wizard"]);
const questionCards = (text: string): Block[] =>
  blocksOf(text).filter((b) => QUESTION_CARDS.has(b.kind) && !(b.kind === "wizard" && b.wizard.phase === "review"));
/** A rule inside the last question: it hides the tab row from a reader that stops at the nearest rule. */
const ruleInDay = (text: string): string => text.replace("  Which day?", `  For the trip:\n  ${"\u2500".repeat(20)}\n  Which day?`);

describe("a form with several questions: the current tab is part of the card", () => {
  it.each(["first", "many-open", "many-ticked", "many-on-field", "many-on-next", "last", "last-on-field", "third-of-three"])(
    "%s, read without colours: no card for a question, since another tab may ask the same",
    (state) => {
      expect(questionCards(stripSgr(raw(state)))).toEqual([]);
    },
  );

  it("the review, read without colours, keeps its card: there is one Submit tab", () => {
    expect(blocksOf(stripSgr(raw("review"))).some((b) => b.kind === "wizard" && b.wizard.phase === "review")).toBe(true);
  });

  it("a rule inside the last question, read without colours: no card", () => {
    expect(questionCards(stripSgr(ruleInDay(raw("last"))))).toEqual([]);
  });

  it("the unread-dialog card on such a form binds its keys to the tab row and the question, never the footer alone", () => {
    const card = blocksOf(stripSgr(raw("many-open"))).find((b) => b.kind === "unread-dialog");
    if (card?.kind !== "unread-dialog") throw new Error("no unread-dialog card");
    const region = DIALOG_CONTRACT["unread-dialog"].region(card.cancel);
    expect(region).toContain("Which sizes?");
    expect(region).toMatch(/^ {2}Ask {2}Color/);
    expect(region.split("\n").at(-1)).toContain("esc to cancel");
  });

  it("an unread-dialog card on any other screen keeps its last row", () => {
    const screen = ["  Some dialog we do not know", "", "  \u276f Yes", "    No", "", "  Esc to cancel"].join("\n");
    const card = blocksOf(screen).find((b) => b.kind === "unread-dialog");
    if (card !== undefined && card.kind === "unread-dialog") expect(card.cancel.bindRegion).toBeUndefined();
  });
});

describe("the generic menu never stands in for a form with several questions", () => {
  it("a rule inside the question and a footer wrapped before its last hints: no menu card", () => {
    const text = raw("many-open")
      .replace("  Which sizes?", `  For the order:\n  ${"\u2500".repeat(20)}\n  Which sizes?`)
      .replace(" \u00b7 space to toggle", "\n  space to toggle");
    expect(stripSgr(text)).toContain("\n  space to toggle");
    expect(blocksOf(text).map((b) => b.kind)).not.toContain("menu");
  });
});
