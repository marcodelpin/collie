import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";

// One AskUserQuestion call with several questions (Claude Code 2.1.353, rows as captured): a digit answers the
// question and the form goes to the next one at once. An Enter behind the digit answers that next question, or
// submits the review, and nobody has seen it.

const HINTS = "\u2191/\u2193 to navigate \u00b7 \u2190/\u2192 to switch \u00b7 enter to select \u00b7 esc to cancel";
const WRAPPED = [HINTS.slice(0, HINTS.indexOf("enter")).trimEnd(), HINTS.slice(HINTS.indexOf("enter"))];

function form(header: string, question: string[], footer: string[]): string {
  return [
    "\u25cf Three questions before I go on.",
    "",
    "\u2500".repeat(100),
    `  ${header}`,
    "",
    ...question.map((row) => `  ${row}`),
    "  \u276f 1. Red",
    "       Warm",
    "    2. Green",
    "       Calm",
    "    3. Type something else",
    "",
    ...footer.map((row) => `  ${row}`),
  ].join("\n");
}
const cardsOf = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" });
/** Every key list a question card's buttons send at once: the wizard's on the form read whole, the pick-one's else. */
function keyLists(block: Block): string[][] {
  if (block.kind === "prompt-select") return block.prompt.options.map((o) => o.keys);
  if (block.kind === "wizard" && block.wizard.phase === "question") return block.wizard.options.map((o) => o.keys);
  if (block.kind === "menu") return block.menu.actions.map((a) => a.keys);
  return [];
}
const keysOf = (text: string): string[][] => cardsOf(text).flatMap(keyLists);
/** The tab row as a styled read gives it: the current tab in reverse video. A plain read says no tab, and then a
 *  question gets no card at all (ask-several-identity.test.ts). */
const mark = (header: string, tab: string): string => header.replace(tab, `\u001b[7m${tab}\u001b[27m`);

describe("the keys of a question that is one of several", () => {
  it.each([
    ["the first question", mark("Ask  Color   Size   Day   Submit", "Color"), ["Which color?"], [HINTS]],
    ["a question after an answered one", mark("Ask  Size \u2714   Color   Submit", "Color"), ["Which color?"], [HINTS]],
    ["a footer wrapped before its last hints", mark("Ask  Color   Day   Submit", "Color"), ["Which color?"], WRAPPED],
    ["a rule in the question hides the tabs", mark("Ask  Color   Day   Submit", "Color"), ["For the new page:", "\u2500".repeat(20), "Which color?"], [HINTS]],
    ["the same, and a wrapped footer", mark("Ask  Color   Day   Submit", "Color"), ["For the new page:", "\u2500".repeat(20), "Which color?"], WRAPPED],
    ["a plain read", "Ask  Color   Size   Day   Submit", ["Which color?"], [HINTS]],
  ])("%s: no key follows the digit", (_name, header, question, footer) => {
    for (const keys of keysOf(form(header, question, footer))) expect(keys).toHaveLength(1);
  });

  it("the first question keeps its card", () => {
    expect(keysOf(form(mark("Ask  Color   Size   Day   Submit", "Color"), ["Which color?"], [HINTS]))).toEqual([["1"], ["2"]]);
  });

  it("the same read without colours: no card, since another tab may ask the same", () => {
    const cards = cardsOf(form("Ask  Color \u2714   Size \u2714   Day   Submit", ["For the trip:", "\u2500".repeat(20), "Which day?"], WRAPPED));
    expect(cards.flatMap(keyLists)).toEqual([]);
  });

  it("a single question keeps its digit and Enter", () => {
    const single = form("Ask \u00b7 Color", ["Which color?"], ["\u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel"]);
    expect(keysOf(single)).toEqual([["1", "Enter"], ["2", "Enter"]]);
  });
});
