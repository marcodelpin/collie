import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { liftAsk, readerBlocks } from "../../surface/lift";
import { stripSgr } from "../../surface/plain";
import { promptsEqual, promptsSameIdentity } from "../prompt-model";
import { detectMenu } from "./menu";
import { detectPromptSelect } from "./prompt-select";

// Claude Code 2.1.35x: with the pointer on a pick-one question's last row (`5. Type something else`) the
// footer reads `enter to submit`, then `ctrl+g to edit in Vim`, in place of `enter to select`. The question
// must stay the question. The fixtures are constructed (fixtures/panes/README.md); the menu is a capture.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (state: string): string => readFileSync(join(PANES_DIR, `claude--v2-1-35x-select-one-${state}--w120.txt`), "utf8");
const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const detect = (text: string) => detectPromptSelect(linesOf(text));

const OPTIONS = ["Staging", "Production", "Both, one after the other", "Neither for now"];
const TYPED = "On staging, but only after the disk is cleaned";
const SUBMIT_FOOTER = "\u2191/\u2193 to navigate \u00b7 enter to submit \u00b7 ctrl+g to edit in Vim \u00b7 esc to cancel";

/** The kinds of the typed blocks. */
const kindsOf = (text: string): string[] =>
  readerBlocks(linesOf(text), "claude")
    .map((b) => b.kind)
    .filter((k) => k !== "raw");

describe("a pick-one ask form with the pointer on its free-text row (Claude Code 2.1.35x)", () => {
  it.each([
    ["open", { focused: false, text: "", pointer: "above" }],
    ["pointer-field", { focused: true, text: "", pointer: "on" }],
    ["field-typed", { focused: true, text: TYPED, pointer: "on" }],
    ["field-typed-off-row", { focused: false, text: TYPED, pointer: "above" }],
  ])("%s: the question with its options, and the last row as its answer field", (state, field) => {
    for (const text of [raw(state), stripSgr(raw(state))]) {
      const m = detect(text)!;
      expect(m).not.toBeNull();
      expect(m.family).toBe("select");
      expect(m.question).toContain("Where should the nightly job run first?");
      expect(m.options.map((o) => o.label)).toEqual(OPTIONS);
      expect(m.options.map((o) => o.keys)).toEqual([1, 2, 3, 4].map((n) => [String(n), "Enter"]));
      expect(m.feedback).toEqual({ key: "5", purpose: "answer", ...field });
      const ask = liftAsk(readerBlocks(linesOf(text), "claude"), 1)!;
      expect(ask.kind).toBe("question");
      expect(ask.options.map((o) => o.label)).toEqual(OPTIONS);
      expect(ask.edge).toBeUndefined();
    }
    expect(kindsOf(raw(state))).toEqual(["prompt-select"]);
  });

  it("the four states are one dialog, and no two of them are the same screen", () => {
    const models = ["open", "pointer-field", "field-typed", "field-typed-off-row"].map((s) => detect(raw(s))!);
    for (const [i, a] of models.entries()) {
      for (const [j, b] of models.entries()) {
        expect(promptsSameIdentity(a, b), `${i} ${j}`).toBe(true);
        expect(promptsEqual(a, b), `${i} ${j}`).toBe(i === j);
      }
    }
  });

  it("a typed answer that wraps onto many rows keeps the question, and is rejoined", () => {
    const words = Array.from({ length: 150 }, (_, i) => `word${i}`);
    const rows: string[] = [];
    for (let i = 0; i < words.length; i += 10) rows.push(words.slice(i, i + 10).join(" "));
    for (const state of ["field-typed", "field-typed-off-row"]) {
      const m = detect(raw(state).replace(TYPED, rows.join("\n       ")))!;
      expect(m.options.map((o) => o.label)).toEqual(OPTIONS);
      expect(m.feedback?.text).toBe(words.join(" "));
      expect(m.feedback?.lines).toBe(15);
    }
  });

  it("a last row that is `Chat about this` is never taken for the field", () => {
    const text = raw("field-typed-off-row").replace(TYPED, `${TYPED}\n    6. Chat about this`);
    const m = detect(text)!;
    expect(m.feedback).toBeUndefined();
    expect(m.options.at(-1)!.label).toBe("Chat about this");
  });

  it("a footer a narrow pane wrapped is the same footer", () => {
    const wrapped = raw("pointer-field").replace("ctrl+g to edit in Vim \u00b7 esc to cancel", "ctrl+g to edit in Vim\n  \u00b7 esc to cancel");
    const broken = raw("pointer-field").replace("in Vim \u00b7 esc to cancel", "in Vim \u00b7\n  esc to cancel");
    for (const text of [wrapped, broken]) {
      expect(detect(text)?.options.map((o) => o.label)).toEqual(OPTIONS);
      expect(promptsSameIdentity(detect(text)!, detect(raw("open"))!)).toBe(true);
    }
  });
});

describe("the same footer words on another screen claim nothing", () => {
  it("a real menu stays a menu with exactly the keys its footer names", () => {
    const captured = readFileSync(join(PANES_DIR, "claude--menu-model-picker.txt"), "utf8");
    const footer = "Enter to set as default \u00b7 s to use this session only \u00b7 Esc to cancel";
    expect(captured).toContain(footer);
    const menu = captured.replace(footer, SUBMIT_FOOTER);
    expect(detect(menu)).toBeNull();
    expect(kindsOf(menu)).toEqual(["menu"]);
    expect(detectMenu(linesOf(menu))!.actions.map((a) => a.label)).toEqual(["Submit", "Edit in Vim", "Cancel"]);
  });

  const field = raw("pointer-field");
  it.each([
    ["no `Ask` header under the rule", field.replace("\u001b[1mAsk\u001b[0m", "\u001b[1mPick\u001b[0m")],
    ["the pointer on an option", raw("open").replace("enter to select", "enter to submit")],
    ["no pointer at all", field.replace("\u276f", " ")],
    ["a checkbox on the pointed row", field.replace("\u001b[2mType something else", "[ ] \u001b[2mType something else")],
    ["no dialog rule", field.replace("\u2500".repeat(120), "")],
  ])("%s: not read as the question", (_, text) => {
    expect(text).not.toBe(field);
    expect(detect(text)).toBeNull();
  });
});
