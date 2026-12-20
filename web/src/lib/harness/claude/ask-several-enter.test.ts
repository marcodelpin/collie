import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines } from "../../blocks";
import { detectPromptSelect } from "./prompt-select";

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
const keysOf = (text: string) => detectPromptSelect(splitLines(parseAnsi(text)))?.options.map((o) => o.keys);

describe("the keys of a question that is one of several", () => {
  it.each([
    ["the first question", "Ask  Color   Size   Day   Submit", ["Which color?"], [HINTS]],
    ["a question after an answered one", "Ask  Size \u2714   Color   Submit", ["Which color?"], [HINTS]],
    ["a footer wrapped before its last hints", "Ask  Color   Day   Submit", ["Which color?"], WRAPPED],
    ["a rule in the question hides the tabs", "Ask  Color   Day   Submit", ["For the new page:", "\u2500".repeat(20), "Which color?"], [HINTS]],
    ["the same, and a wrapped footer", "Ask  Color   Day   Submit", ["For the new page:", "\u2500".repeat(20), "Which color?"], WRAPPED],
  ])("%s: no key follows the digit", (_name, header, question, footer) => {
    expect(keysOf(form(header, question, footer))).toEqual([["1"], ["2"]]);
  });

  it("a footer a narrow pane cut inside a word, under a rule that hides the tabs", () => {
    const cut = [HINTS.slice(0, 27), HINTS.slice(27, 54), HINTS.slice(54)];
    expect(cut[0]).toMatch(/to sw$/);
    for (const keys of keysOf(form("Ask  Color   Submit", ["\u2500".repeat(20), "Which color?"], cut)) ?? []) expect(keys).toHaveLength(1);
  });

  it("the first question keeps its card", () => {
    expect(keysOf(form("Ask  Color   Size   Day   Submit", ["Which color?"], [HINTS]))).toEqual([["1"], ["2"]]);
  });

  it("words in the answer or in a description do not make one question several", () => {
    const single = form("Ask \u00b7 Color", ["Which color?"], ["\u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel"]);
    const typed = single.replace("3. Type something else", "3. Blue, and use\n       \u2190/\u2192 to switch tabs");
    const described = single.replace("       Warm", "       \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n       Ask  before applying this color");
    for (const text of [typed, described]) expect(keysOf(text)?.slice(0, 2)).toEqual([["1", "Enter"], ["2", "Enter"]]);
  });

  it("a single question keeps its digit and Enter", () => {
    const single = form("Ask \u00b7 Color", ["Which color?"], ["\u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel"]);
    expect(keysOf(single)).toEqual([["1", "Enter"], ["2", "Enter"]]);
  });
});
