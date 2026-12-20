import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block, type StyledLine } from "../../blocks";
import { buildBlocks } from "../index";
import { wizardsEqual, wizardsSameIdentity } from "../wizard-model";
import { liftDialog } from "../../surface/lift";
import { stripSgr } from "../../surface/plain";
import { SeveralPane } from "../../../test/ask-several-pane";

// One AskUserQuestion call with SEVERAL questions on Claude Code 2.1.353. The header is a row of tabs,
// `Ask  Color   Size   Day   Submit`, with a check after each answered one. A digit on a pick-one question
// answers it AND goes to the next, so a key behind it lands on a question nobody has seen (collie-4as).
// Every file is a capture of one real form.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const STATES = ["first", "many-open", "many-ticked", "many-on-field", "many-on-next", "last", "last-on-field", "review", "third-of-three"] as const;
type State = (typeof STATES)[number];

const raw = (state: State): string => readFileSync(join(PANES_DIR, `claude--v2-1-353-ask-several-${state}--w120.txt`), "utf8");
const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const blocksOf = (text: string): Block[] => buildBlocks(linesOf(text), { agent: "claude" });
const kindsOf = (text: string): string[] => blocksOf(text).map((b) => b.kind).filter((k) => k !== "raw");

/** Every key list a block's buttons send at once. */
function keyLists(block: Block): string[][] {
  if (block.kind === "prompt-select") return block.prompt.options.map((o) => o.keys);
  if (block.kind === "wizard" && block.wizard.phase === "question") return block.wizard.options.map((o) => o.keys);
  if (block.kind === "menu") return block.menu.actions.map((a) => a.keys);
  return [];
}

describe("a form with several questions: no tap reaches a question the card did not show", () => {
  it.each(STATES)("%s: no button sends a second key", (state) => {
    for (const text of [raw(state), stripSgr(raw(state))]) {
      for (const keys of blocksOf(text).flatMap(keyLists)) expect(keys).toHaveLength(1);
    }
  });

  it("the first question keeps its card, and each option is its digit alone; a plain read has none (collie-4as)", () => {
    expect(blocksOf(raw("first")).flatMap(keyLists)).toEqual([["1"], ["2"]]);
    expect(blocksOf(stripSgr(raw("first"))).flatMap(keyLists)).toEqual([]);
  });

  it("the first question binds a tap to its own rows", () => {
    expect(liftDialog(blocksOf(raw("first")))?.region).toContain("Which color?");
  });

  it("a first question whose tab row was cut binds a tap to its own rows and to the tab row", () => {
    const text = raw("first").replace(/ {3}Day .*/, " \u2026");
    expect(stripSgr(text)).toContain("Ask  Color   Size \u2026");
    expect(kindsOf(text)).toEqual(["prompt-select"]);
    expect(liftDialog(blocksOf(text))?.region).toContain("Which color?");
    const card = blocksOf(text).find((b) => b.kind === "prompt-select");
    if (card?.kind !== "prompt-select") throw new Error("no pick-one card");
    expect(card.prompt.bindRegion).toMatch(/^ {2}Ask {2}Color {3}Size \u2026\n[\s\S]*Which color\?/);
    expect(card.prompt.askRegion).toContain("current tab: Color");
  });

  it("the same, read without colours: no card, since the current tab is unknown", () => {
    const text = stripSgr(raw("first")).replace(/ {3}Day .*/, " \u2026");
    expect(kindsOf(text)).not.toContain("prompt-select");
  });

  it("the same question alone in its call still takes the digit and Enter", () => {
    const one = raw("first").replace(/Ask .*Submit/, "Ask\u001b[0m \u00b7 Color").replace("\u2190/\u2192 to switch \u00b7 ", "");
    expect(one).toContain("\u00b7 Color");
    expect(blocksOf(one).flatMap(keyLists)).toEqual([["1", "Enter"], ["2", "Enter"]]);
  });

  it("the review: Cancel is a button, never a text row whose digit would cancel the form", () => {
    // Fewer than two checks on the tabs, and an answer that reads like a question.
    const text = raw("review").replace(/ \u2714/g, "").replace(/Friday(?=\s*\n\s*\n)/, "Why not Friday?");
    expect(stripSgr(text)).toMatch(/Why not Friday\?\s*\n\s*\n.*1\. Submit answers/);
    for (const block of [text, stripSgr(text)].flatMap(blocksOf)) {
      if (block.kind === "prompt-select") expect(block.prompt.feedback).toBeUndefined();
      if (block.kind === "wizard") expect(block.wizard.phase).toBe("review");
      for (const keys of keyLists(block)) expect(keys).toHaveLength(1);
    }
  });

  it("the review under a tab row that was cut: Cancel is still a button", () => {
    const text = stripSgr(raw("review")).replace(/ {2}Ask {2}Color .*/, "  Ask  Color   Size \u2026").replace(/Friday(?=\s*\n\s*\n)/, "Why not Friday?");
    const cards = blocksOf(text).filter((b) => b.kind === "prompt-select");
    expect(cards.flatMap(keyLists)).toEqual([["1"], ["2"]]);
    for (const card of cards) expect(card.kind === "prompt-select" && card.prompt.feedback).toBeUndefined();
  });

  it.each(STATES)("%s: never a menu, whose Cancel ends every question and whose Enter answers one", (state) => {
    for (const text of [raw(state), stripSgr(raw(state))]) expect(kindsOf(text)).not.toContain("menu");
  });

  it("a header cut or wrapped by a narrow pane is still several questions", () => {
    const tabs = /  Ask {2}Color .*Submit/;
    for (const header of ["  Ask  Color   Size \u2026", "  Ask  Color   Size\n  Day   Submit", "  Ask  Color  Size  Day  Submit"]) {
      const text = stripSgr(raw("first")).replace(tabs, header);
      expect(text).toContain(header);
      for (const keys of blocksOf(text).flatMap(keyLists)) expect(keys).toHaveLength(1);
      const many = stripSgr(raw("many-open")).replace(tabs, header);
      expect(many).toContain(header);
      expect(kindsOf(many)).not.toContain("menu");
    }
  });
});

describe("a form with several questions that no reader knows", () => {
  it("keeps a way out: the unread-dialog card, never a card with Cancel alone", () => {
    // A pick-many question whose advance row says something else: no reader takes it.
    const text = raw("many-open").replace("Next", "Carry on");
    expect(text).toContain("Carry on");
    expect(kindsOf(text)).toEqual(["unread-dialog"]);
  });
});

/** The one card on a screen, without its rows. */
const cardOf = (text: string): Block => blocksOf(text).find((b) => b.kind !== "raw")!;
const wizardOf = (text: string) => {
  const card = cardOf(text);
  if (card.kind !== "wizard") throw new Error(`not a wizard: ${card.kind}`);
  return card.wizard;
};
const multiOf = (text: string) => {
  const card = cardOf(text);
  if (card.kind !== "multi-select" || card.multi.phase !== "checkbox") throw new Error(`not a pick-many question: ${card.kind}`);
  return card.multi;
};
/** The tabs in short: `>` the current one, `+` an answered one. */
const tabsOf = (steps: readonly { label: string; current: boolean; answered: boolean }[] | null) =>
  steps?.map((s) => `${s.current ? ">" : ""}${s.label}${s.answered ? "+" : ""}`);

describe("the cards of a form with several questions", () => {
  it("a pick-one question: its tabs, its words, and one digit for each option", () => {
    const first = wizardOf(raw("first"));
    expect(tabsOf(first.steps)).toEqual([">Color", "Size", "Day"]);
    expect(first).toMatchObject({
      phase: "question",
      question: "Which color?",
      options: [
        { label: "Red", description: "Red", keys: ["1"], chosen: false, escape: false },
        { label: "Green", description: "Green", keys: ["2"], chosen: false, escape: false },
      ],
    });
    expect(tabsOf(wizardOf(raw("last")).steps)).toEqual(["Color+", "Size+", ">Day"]);
    expect(tabsOf(wizardOf(raw("third-of-three")).steps)).toEqual(["Color+", "Day+", ">City"]);
  });

  it("a pick-many question: its boxes, Next, and where the pointer is", () => {
    const open = multiOf(raw("many-open"));
    expect(open).toMatchObject({ question: "Which sizes?", advanceLabel: "Next", pointer: "option", escape: null, toggle: "digit" });
    expect(open.options.map((o) => [o.n, o.label, o.checked])).toEqual([[1, "Small", false], [2, "Large", false]]);
    expect(tabsOf(open.steps)).toEqual(["Color+", ">Size", "Day"]);
    const ticked = multiOf(raw("many-ticked"));
    expect(ticked.options.map((o) => o.checked)).toEqual([true, false]);
    expect(tabsOf(ticked.steps)).toEqual(["Color+", ">Size+", "Day"]);
    expect(multiOf(raw("many-on-field"))).toMatchObject({ pointer: "field", field: { n: 3, focused: true, text: "" } });
    expect(multiOf(raw("many-on-next"))).toMatchObject({ pointer: "advance", field: { focused: false, pointer: "below" } });
    // The check the tab gains with a tick is the macro's own doing, so the dialog stays the same one.
    expect(ticked.signature).toBe(open.signature);
  });

  it("the review: every answer, and its two buttons take their digits", () => {
    const review = wizardOf(raw("review"));
    expect(review).toMatchObject({
      phase: "review",
      incomplete: false,
      answers: [{ question: "Color", answer: "Red" }, { question: "Size", answer: "Small" }, { question: "Day", answer: "Friday" }],
    });
    expect(tabsOf(review.steps)).toEqual(["Color+", "Size+", "Day+"]);
    expect(review.phase === "review" && (review.submitKeys ?? review.cancelKeys)).toBeUndefined();
  });

  it("a read with no styling keeps the review's card and offers none for a question (collie-4as)", () => {
    const plain = wizardOf(stripSgr(raw("review")));
    expect(plain.phase).toBe("review");
    expect(plain.signature).toBe(wizardOf(raw("review")).signature);
    for (const state of ["first", "last", "third-of-three", "many-open", "many-ticked", "many-on-field", "many-on-next"] as const) {
      expect(kindsOf(stripSgr(raw(state)))).not.toContain("wizard");
      expect(kindsOf(stripSgr(raw(state)))).not.toContain("multi-select");
    }
  });

  it("a question with no answer yet makes the review incomplete", () => {
    const text = raw("review").replace("Size \u2714", "Size").replace(/(Size: {3}\S*)Small/, "$1");
    expect(stripSgr(text)).toMatch(/Size:\s*\n/);
    expect(wizardOf(text)).toMatchObject({ phase: "review", incomplete: true, answers: [{ question: "Color" }, { question: "Day" }] });
  });

  it("an answer that wraps is read whole, and a review that hides an answer is not shown", () => {
    const wrapped = raw("review").replace(/(Size:[^\n]*)Small/, "$1Small, Large, and the ones\n          between them");
    expect(wizardOf(wrapped)).toMatchObject({ answers: [{}, { answer: "Small, Large, and the ones between them" }, {}] });
    const hidden = raw("review").replace(/\n[^\n]*Size: [^\n]*/, "");
    expect(stripSgr(hidden)).not.toContain("Size:");
    expect(kindsOf(hidden)).toEqual(["unread-dialog"]);
  });

  it("the current tab is told by its column: two questions may share a header", () => {
    const twin = raw("last").replace("Color \u2714", "Day \u2714");
    expect(tabsOf(wizardOf(twin).steps)).toEqual(["Day+", "Size+", ">Day"]);
  });

  it("the same words under another tab make another ask", () => {
    const pane = new SeveralPane([
      { header: "Rename", question: "Go ahead?", options: ["Yes", "No"] },
      { header: "Delete", question: "Go ahead?", options: ["Yes", "No"] },
    ]);
    const first = liftDialog(blocksOf(pane.draw()))!;
    pane.tab = 1;
    const second = liftDialog(blocksOf(pane.draw()))!;
    expect(second.region).toBe(first.region);
    expect(second.hash).not.toBe(first.hash);
  });

  it("two tabs marked at once is a screen nobody knows: no step is guessed", () => {
    const text = raw("first").replace(" Size ", "\u001b[7m Size \u001b[0m");
    expect(blocksOf(text).some((b) => b.kind === "wizard")).toBe(false);
    for (const keys of blocksOf(text).flatMap(keyLists)) expect(keys).toHaveLength(1);
  });
});

describe("the text row of a pick-one question among several", () => {
  const form = (...text: string[]) => {
    const pane = new SeveralPane([
      { header: "Color", question: "Which color?", options: ["Red", "Green"] },
      { header: "Day", question: "Which day?", options: ["Monday", "Friday"] },
    ]);
    pane.held[0]!.text = text;
    return pane;
  };
  const fieldOf = (text: string) => {
    const w = wizardOf(text);
    if (w.phase !== "question") throw new Error("not a question");
    return w.field;
  };

  it("is a field with its place, never an option, and is reached with arrows alone", () => {
    expect(fieldOf(raw("first"))).toEqual({ key: "3", focused: false, text: "", chosen: false, pointer: "above", lines: 1, byArrows: true });
    expect(fieldOf(raw("last"))).toMatchObject({ focused: false, pointer: "above" });
  });

  it("keeps the card while the pointer is on it", () => {
    for (const text of [raw("last-on-field")]) {
      const w = wizardOf(text);
      expect(w).toMatchObject({ phase: "question", question: "Which day?", options: [{ keys: ["1"] }, { keys: ["2"] }] });
      expect(fieldOf(text)).toMatchObject({ focused: true, pointer: "on", text: "" });
    }
    expect(wizardsSameIdentity(wizardOf(raw("last")), wizardOf(raw("last-on-field")))).toBe(true);
    expect(wizardsEqual(wizardOf(raw("last")), wizardOf(raw("last-on-field")))).toBe(false);
  });

  it.each([
    [["Teal"]],
    [["Blue or", "green"]],
    [["1. Red"]],
    [["[x] Ready", "2. Cancel"]],
    [["Chat about this"]],
    [["Submit answers"]],
    [["\u2610 one \u2610 two", "Next"]],
  ])("holds whatever was typed, %j, with the pointer on it and off it", (text) => {
    const pane = form(...text);
    for (const pointer of [1, pane.field]) {
      pane.pointer = pointer;
      const w = wizardOf(pane.draw());
      expect(w.phase === "question" && w.options.map((o) => o.label)).toEqual(["Red", "Green"]);
      expect(fieldOf(pane.draw())).toMatchObject({ text: text.join(" "), lines: text.length, focused: pointer === pane.field });
    }
  });

  it("what is typed is not another dialog; another tab is", () => {
    const empty = wizardOf(form().draw());
    const pane = form("Blue or", "green");
    pane.pointer = pane.field;
    expect(wizardsSameIdentity(empty, wizardOf(pane.draw()))).toBe(true);
    pane.tab = 1;
    expect(wizardsSameIdentity(empty, wizardOf(pane.draw()))).toBe(false);
  });
});
