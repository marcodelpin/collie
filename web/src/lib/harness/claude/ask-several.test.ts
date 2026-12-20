import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block, type StyledLine } from "../../blocks";
import { buildBlocks } from "../index";
import { liftDialog } from "../../surface/lift";
import { stripSgr } from "../../surface/plain";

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

  it("the first question keeps its card, and each option is its digit alone", () => {
    for (const text of [raw("first"), stripSgr(raw("first"))]) {
      expect(blocksOf(text).flatMap(keyLists)).toEqual([["1"], ["2"]]);
    }
  });

  it("the first question binds a tap to its own rows, on a plain read too", () => {
    for (const text of [raw("first"), stripSgr(raw("first"))]) expect(liftDialog(blocksOf(text))?.region).toContain("Which color?");
  });

  it("the same question alone in its call still takes the digit and Enter", () => {
    const one = raw("first").replace(/Ask .*Submit/, "Ask\u001b[0m \u00b7 Color");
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
