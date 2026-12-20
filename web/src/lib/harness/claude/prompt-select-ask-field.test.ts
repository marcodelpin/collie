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
// must stay the question. The `2-1-353` files are captures; `2-1-35x` is the one constructed screen
// (fixtures/panes/README.md), kept for its `\u2502` rail, and the other states here are built from it.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const pane = (name: string): string => readFileSync(join(PANES_DIR, `claude--${name}--w120.txt`), "utf8");
const real = (state: string): string => pane(`v2-1-353-select-one-${state}`);
const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const detect = (text: string) => detectPromptSelect(linesOf(text));

const OPTIONS = ["Staging", "Production", "Both, one after the other", "Neither for now"];
const TYPED = "On staging, but only after the disk is cleaned";
const SUBMIT_FOOTER = "\u2191/\u2193 to navigate \u00b7 enter to submit \u00b7 ctrl+g to edit in Vim \u00b7 esc to cancel";

/** The constructed screen as plain text, in one of its four states, the field holding `typed`. */
function raw(state: string, typed = TYPED): string {
  const field = stripSgr(pane("v2-1-35x-select-one-pointer-field"));
  const text = state.startsWith("field-typed") ? field.replace("Type something else", () => typed) : field;
  if (state === "pointer-field" || state === "field-typed") return text;
  const row = state === "open" ? "1. Staging" : "4. Neither";
  return text.replace("\u276f 5.", "  5.").replace(`  ${row}`, `\u276f ${row}`).replace("enter to submit \u00b7 ctrl+g to edit in Vim", "enter to select");
}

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
    const text = raw(state);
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

describe("the same form, captured on Claude Code 2.1.353", () => {
  const WRAPPED = `ciao${"parola ".repeat(30).trim()}`;
  it.each([
    ["open", { focused: false, text: "", pointer: "above" }],
    ["field-empty", { focused: true, text: "", pointer: "on" }],
    ["field-typed", { focused: true, text: "ciao", pointer: "on" }],
    ["field-wrapped", { focused: true, text: WRAPPED, pointer: "on", lines: 2 }],
    ["field-wrapped-off-row", { focused: false, text: WRAPPED, pointer: "above", lines: 2 }],
  ])("%s: the question, its four options and its field, styled and plain", (state, field) => {
    for (const text of [real(state), stripSgr(real(state))]) {
      const m = detect(text)!;
      expect(m.question).toBe("Which color?");
      expect(m.options.map((o) => o.label)).toEqual(["Red", "Green", "Blue", "Yellow"]);
      expect(m.feedback).toEqual({ key: "5", purpose: "answer", ...field });
      expect(promptsSameIdentity(m, detect(real("open"))!)).toBe(true);
      expect(kindsOf(text)).toEqual(["prompt-select"]);
    }
  });
});

describe("what the answer says never changes whose text it is", () => {
  it.each([
    "Chat about this tomorrow",
    "Chat about this",
    "Yes, and tell Claude what to do next",
    "No, and tell Claude what to do differently",
    "Tell Claude what to change",
    "Type something shorter next time",
    "[x] Ready",
    "[ ] Not ready",
    "1. Staging first",
    "\u2714 tests \u2714 docs",
  ])("`%s` is the field's text, with the pointer on the row and off it", (typed) => {
    for (const state of ["field-typed", "field-typed-off-row"]) {
      const m = detect(raw(state, typed))!;
      expect(m, state).not.toBeNull();
      expect(m.options.map((o) => o.label)).toEqual(OPTIONS);
      expect(m.feedback).toMatchObject({ key: "5", focused: state === "field-typed", text: typed });
      expect(kindsOf(raw(state, typed))).toEqual(["prompt-select"]);
    }
  });

  it.each(["6. Sign off", "1. Sign off\n       2. Go home", "5. Sign off", "3. Sign off"])("a wrapped row that starts with a number stays in the answer: %s", (tail) => {
    for (const state of ["field-typed", "field-typed-off-row"]) {
      const m = detect(raw(state, `Finish step\n       ${tail}`))!;
      expect(m, state).not.toBeNull();
      expect(m.options.map((o) => o.label)).toEqual(OPTIONS);
      expect(m.feedback).toMatchObject({ key: "5", text: `Finish step ${tail.replace(/\n\s+/, " ")}`, lines: 1 + tail.split("\n").length });
    }
  });
});

describe("rows that only look like the field or the escape row", () => {
  it("an option whose label begins `Type something` stays an option of the ask form", () => {
    for (const state of ["open", "field-typed"]) {
      const m = detect(raw(state).replace("2. Production", "2. Type something to the log"))!;
      expect(m.options.map((o) => o.label)).toEqual(["Staging", "Type something to the log", ...OPTIONS.slice(2)]);
      expect(m.feedback?.key).toBe("5");
    }
  });

  it("the older form, with its ruled-off escape row: an answer that begins like that row is still the field", () => {
    const rule = "\u2500".repeat(120);
    const older = (typed: string) =>
      [rule, " \u2610 Target", "", "Which host?", "", "\u276f 1. Staging", "  2. Production", `  3. ${typed}`, rule, "  4. Chat about this", "", "Enter to select \u00b7 \u2191/\u2193 to navigate \u00b7 Esc to cancel"].join("\n");
    expect(detect(older("Type something."))!.feedback).toMatchObject({ key: "3", text: "" });
    const m = detect(older("Chat about this tomorrow"))!;
    expect(m.feedback).toMatchObject({ key: "3", purpose: "answer", text: "Chat about this tomorrow" });
    expect(m.options.map((o) => o.label)).toEqual(["Staging", "Production", "Chat about this"]);
  });
});

describe("a long or unusual question", () => {
  const RULE = "\u2500".repeat(120);
  const dialog = (above: string[], pointed: 1 | 3) =>
    [
      "\u25cf One question.",
      RULE,
      "  Ask \u00b7 Target",
      "",
      ...above,
      `  ${pointed === 1 ? "\u276f" : " "} 1. Staging`,
      "    2. Production",
      `  ${pointed === 3 ? "\u276f" : " "} 3. After lunch`,
      "",
      pointed === 3 ? `  ${SUBMIT_FOOTER}` : "  \u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel",
    ].join("\n");

  it.each([1, 3] as const)("a header 54 rows above the options still names the field (pointer on row %i)", (pointed) => {
    const rows = [...Array.from({ length: 15 }, (_, i) => `  Note ${i}.`), "  Which host?", ...Array.from({ length: 35 }, (_, i) => `  Remark ${i}.`)];
    const m = detect(dialog(rows, pointed))!;
    expect(m.options.map((o) => o.label)).toEqual(["Staging", "Production"]);
    expect(m.feedback).toMatchObject({ key: "3", text: "After lunch", focused: pointed === 3 });
  });

  it("a question with no question mark gets its card, pointer on the field or on an option", () => {
    for (const state of ["field-empty", "field-typed", "open"]) {
      const text = real(state).replaceAll("Which color?", "Choose a color.");
      const m = detect(text)!;
      expect(m, state).not.toBeNull();
      expect(m.question).toBe("Choose a color.");
      expect(m.options).toHaveLength(4);
      expect(kindsOf(text)).toEqual(["prompt-select"]);
    }
  });

  it("no question row at all: the menu the footer spells, never an unread card", () => {
    const text = stripSgr(real("field-empty")).replace("\n  Which color?\n    1.", "\n    1.");
    expect(detect(text)).toBeNull();
    expect(kindsOf(text)).toEqual(["menu"]);
  });
});

describe("a newer panel under an old question", () => {
  const RULE = "\u2500".repeat(120);
  it.each([
    ["under a rule", [RULE, "  Edit response", "", "  my draft", ""]],
    ["under a labelled border", ["\u2500\u2500\u2500\u2500 Edit response \u2500\u2500\u2500\u2500", "", "  my draft", ""]],
  ])("an `Edit response` panel %s stays a menu", (_, panel) => {
    const text = [stripSgr(real("field-typed")).trimEnd(), ...panel, `  ${SUBMIT_FOOTER}`].join("\n");
    expect(detect(text)).toBeNull();
    expect(kindsOf(text)).toEqual(["menu"]);
  });

  it("a panel whose footer says `enter to select` does not bring the old question back", () => {
    const text = [stripSgr(real("field-typed")).trimEnd(), RULE, "  Pick a file", "", "  notes.txt", "", "  enter to select \u00b7 esc to cancel"].join("\n");
    expect(detect(text)).toBeNull();
  });

  it("the captured /effort panel with that footer reads as it does alone", () => {
    const effort = stripSgr(pane("menu-effort-slider")).trimEnd().split("\n");
    const top = effort.findLastIndex((row) => /^\s*\u2594{20,}/u.test(row));
    const panel = [...effort.slice(top, -1), `  ${SUBMIT_FOOTER}`].join("\n");
    const under = `${stripSgr(real("field-typed")).trimEnd()}\n${panel}`;
    expect(detect(under)).toBeNull();
    expect(kindsOf(under)).toEqual(kindsOf(panel));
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
    ["no `Ask` header under the rule", field.replace("  Ask \u00b7", "  Pick \u00b7")],
    ["the pointer on an option", raw("open").replace("enter to select", "enter to submit")],
    ["no pointer at all", field.replace("\u276f", " ")],
    ["a checkbox on every row, the pick-many form", field.replace(/([1-5])\. /g, "$1. [ ] ")],
    ["no dialog rule", field.replace("\u2500".repeat(120), "")],
  ])("%s: not read as the question", (_, text) => {
    expect(text).not.toBe(field);
    expect(detect(text)).toBeNull();
  });
});

describe("a screen the form's reader leaves to the other readers", () => {
  const MENU_KEYS = [["Enter"], ["ctrl+g"], ["Escape"]];
  const menuKeys = (text: string) => detectMenu(linesOf(text))?.actions.map((a) => a.keys);

  it("a panel with a title in its border under an open question reads as the panel alone", () => {
    const whole = stripSgr(readFileSync(join(PANES_DIR, "claude--v2283-fullscreen-plugin-marketplaces-changed--w82.txt"), "utf8")).split("\n");
    const panel = whole.slice(whole.findIndex((row) => row.startsWith("\u2594"))).join("\n");
    const both = `${stripSgr(real("open")).trimEnd()}\n\n${panel}`;
    expect(detect(both)).toBeNull();
    expect(kindsOf(both)).toEqual(kindsOf(panel));
    expect(menuKeys(both)).toEqual(menuKeys(panel));
  });

  it("an answer row shaped like a dialog's overflow notice: the menu the footer spells, never an empty field", () => {
    const on = raw("field-typed", "\n       \u2191 2 more lines of logs");
    expect(detect(on)).toBeNull();
    expect(menuKeys(on)).toEqual(MENU_KEYS);
    const off = on.replace("\u276f 5.", "  5.").replace("  4. Neither", "\u276f 4. Neither").replace("enter to submit \u00b7 ctrl+g to edit in Vim", "enter to select");
    expect(off).not.toBe(on);
    expect(detect(off)?.feedback?.text).not.toBe("");
  });

  it("a question row shaped like a wizard's steps: the menu, never a wizard whose digit is typed into the field", () => {
    const steps = raw("field-typed", "ciao").replace("Where should the nightly job run first?", "\u2610 Build  \u2610 Test  \u2714 Submit\n  Where should the nightly job run first?");
    expect(steps).toContain("\u2714 Submit");
    expect(kindsOf(steps)).toEqual(["menu"]);
    expect(menuKeys(steps)).toEqual(MENU_KEYS);
  });
});
