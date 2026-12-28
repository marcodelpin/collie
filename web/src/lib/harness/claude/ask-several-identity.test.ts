import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";
import { stripSgr } from "../../surface/plain";

// Which question of a form with several questions a card stands for (collie-4as, codex s1-r1 and s2-r1). Two tabs
// may ask the same words with the same options; only the reverse video on the tab row tells them apart, and the
// checks on that row tell an open question from the review. A read that cannot say which tab is current offers no
// card for a question, and every key binds to the tab row as well as to the question.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (state: string): string => readFileSync(join(PANES_DIR, `claude--v2-1-353-ask-several-${state}--w120.txt`), "utf8");
const blocksOf = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" });
/** The cards of the tabbed readers. Any other card on such a screen is the one 4f3ad8860 offered (ask-several-golden). */
const NEW_CARDS = new Set(["multi-select", "wizard"]);
const questionCards = (text: string): Block[] => blocksOf(text).filter((b) => NEW_CARDS.has(b.kind));
/** A rule inside the last question: it hides the tab row from a reader that stops at the nearest rule. */
const ruleInDay = (text: string): string => text.replace("  Which day?", `  For the trip:\n  ${"\u2500".repeat(20)}\n  Which day?`);

describe("a form with several questions: the current tab is part of the card", () => {
  it.each(["first", "many-open", "many-ticked", "many-on-field", "many-on-next", "last", "last-on-field", "third-of-three"])(
    "%s, read without colours: none of the new cards, since another tab may ask the same",
    (state) => {
      expect(questionCards(stripSgr(raw(state)))).toEqual([]);
    },
  );

  // The review is the one tab its own rows name: two buttons and no text row, which every question ends with, under
  // one `<label>:` row for each tab. So a read without colours may show it (collie-9r3).
  const review = readFileSync(join(PANES_DIR, "claude--v2358-ask-tabs-review--w56.txt"), "utf8");
  const answersOf = (text: string) => questionCards(text).map((b) => (b.kind === "wizard" && b.wizard.phase === "review" ? b.wizard.answers : null));

  it("the review, read without colours, shows the same answers as with them", () => {
    expect(answersOf(review)[0]).toHaveLength(3);
    expect(answersOf(stripSgr(review))).toEqual(answersOf(review));
    expect(answersOf(stripSgr(raw("review")))).toEqual(answersOf(raw("review")));
  });

  it.each([
    ["a third row under the two buttons: a question whose options have their words", (t: string) => t.replace("    2. Cancel", "    2. Cancel\n    3. Type something.")],
    ["a tab with no row of its own", (t: string) => t.replace(/^ {2}Toppings: .*\n/mu, "")],
    ["the rows in another order than the tabs", (t: string) => t.replace("  Phone app: ", "  Swap: ").replace("  Toppings: ", "  Phone app: ").replace("  Swap: ", "  Toppings: ")],
    ["other words on a button", (t: string) => t.replace("Submit answers", "Submit it")],
  ])("%s, read without colours: no card of this form", (_what, change) => {
    const plain = stripSgr(review);
    expect(change(plain)).not.toBe(plain);
    expect(questionCards(change(plain))).toEqual([]);
  });

  it("a rule inside the last question, read without colours: none of the new cards", () => {
    expect(questionCards(stripSgr(ruleInDay(raw("last"))))).toEqual([]);
  });
});
