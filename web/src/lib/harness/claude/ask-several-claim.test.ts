import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";
import { stripSgr } from "../../surface/plain";
import { claimAskTabs } from "./ask-tabs";
import { lineText } from "./markers";
import { readKeyHintFooter } from "../menu-hints";

// The one claim rule of the cards of a form with several questions (ask-tabs.ts, claimAskTabs): the tab row read
// whole with `Submit` last, exactly one tab in reverse video (or none, on a review its own rows prove, collie-9r3), the dialog's rule directly above it, the form's
// own footer, and one pointer. Each screen below breaks ONE of the five on a real 2.1.353 capture, and then none of
// the new cards is offered: the screen is read as 4f3ad8860 read it (ask-several-golden.test.ts) (collie-4as).

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const FORMS = ["first", "many-open", "review"] as const;
type Form = (typeof FORMS)[number];

const raw = (form: Form): string => readFileSync(join(PANES_DIR, `claude--v2-1-353-ask-several-${form}--w120.txt`), "utf8");
const blocksOf = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" });
/** The cards of the tabbed readers: a pick-one question or the review (wizard), a pick-many question. */
const newCards = (text: string): Block[] => blocksOf(text).filter((b) => b.kind === "wizard" || b.kind === "multi-select");

/** `text` with the tab row (the row that reads `Ask  ...`) changed by `edit`. */
function onTabRow(text: string, edit: (row: string) => string): string {
  const rows = text.split("\n");
  const at = rows.findIndex((row) => /^\s*Ask {2}/.test(stripSgr(row)));
  if (at < 0) throw new Error("no tab row");
  rows[at] = edit(rows[at]!);
  return rows.join("\n");
}

/** The same screen with a second tab in reverse video: Size on the first question, Color on the others. */
const secondCurrent = {
  first: (row: string) => row.replace("\u001b[0m  Size   Day", "\u001b[0m \u001b[7m Size \u001b[0m  Day"),
  "many-open": (row: string) => row.replace("\u001b[0mColor \u2714", "\u001b[0m\u001b[7mColor \u2714\u001b[0m"),
  review: (row: string) => row.replace("\u001b[0mColor \u2714", "\u001b[0m\u001b[7mColor \u2714\u001b[0m"),
} satisfies Record<Form, (row: string) => string>;

/** The same screen with its footer wrapped onto two rows before the hint that names what the keys do. */
const wrapFooter = (text: string): string => text.replace(/ \u00b7 (enter to select|space to toggle)/, " \u00b7\n  $1");

/** The same screen with a second pointer: on the first option's description, or on a second box. */
const secondPointer = {
  first: (text: string) => text.replace("\n       \u001b[38;5;248mRed", "\n  \u276f    \u001b[38;5;248mRed"),
  "many-open": (text: string) => text.replace("\u001b[38;5;248m    2. ", "\u001b[38;5;248m  \u276f 2. "),
  review: (text: string) => text.replace("\u001b[38;5;153m    \u001b[38;5;248m2. ", "\u001b[38;5;153m  \u276f \u001b[38;5;248m2. "),
} satisfies Record<Form, (text: string) => string>;

describe("a form with several questions: the cards are claimed only on a screen read with certainty", () => {
  it.each(FORMS)("%s as captured: one new card", (form) => {
    expect(newCards(raw(form))).toHaveLength(1);
  });

  it.each(["first", "many-open"] as const)("%s, the tab row cut before Submit: none of the new cards", (form) => {
    const text = onTabRow(raw(form), (row) => row.replace(/ {3}Submit\s*$/, " \u2026"));
    expect(stripSgr(text)).toMatch(/Day \u2026\n/);
    expect(newCards(text)).toEqual([]);
  });

  it.each(FORMS)("%s, no tab in reverse video: none of the new cards, but the review, which its own rows prove", (form) => {
    const text = onTabRow(raw(form), (row) => row.replaceAll("\u001b[7m", "").replaceAll("\u001b[1;7m", "\u001b[1m"));
    expect(text).not.toContain("7m");
    expect(newCards(text)).toHaveLength(form === "review" ? 1 : 0);
  });

  it.each(FORMS)("%s, two tabs in reverse video: none of the new cards", (form) => {
    const text = onTabRow(raw(form), secondCurrent[form]);
    expect(text).not.toBe(raw(form));
    expect(newCards(text)).toEqual([]);
  });

  it.each(FORMS)("%s, a blank row between the rule and the tab row: none of the new cards", (form) => {
    const text = onTabRow(raw(form), (row) => `\n${row}`);
    expect(stripSgr(text)).toMatch(/\u2500\n\n\s*Ask {2}/);
    expect(newCards(text)).toEqual([]);
  });

  it.each(FORMS)("%s, the footer wrapped onto two rows, as 2.1.358 draws it in a narrow pane: the same card", (form) => {
    const text = wrapFooter(raw(form));
    expect(stripSgr(text)).toMatch(/to switch \u00b7\n {2}(enter to select|space to toggle) \u00b7 esc to cancel/);
    expect(newCards(text).map((card) => card.kind)).toEqual(newCards(raw(form)).map((card) => card.kind));
  });

  it.each(FORMS)("%s, a footer that names a key this form does not have: none of the new cards", (form) => {
    const text = raw(form).replace("esc to cancel", "x to clear \u00b7 esc to cancel");
    expect(text).not.toBe(raw(form));
    expect(newCards(text)).toEqual([]);
  });

  it.each(FORMS)("%s, a pointer drawn on two rows: none of the new cards", (form) => {
    const text = secondPointer[form](raw(form));
    const shown = stripSgr(text);
    expect(shown.slice(shown.search(/\n\s*Ask {2}/)).match(/^\s*\u276f/gmu)?.length).toBe(2);
    expect(newCards(text)).toEqual([]);
  });
});

describe("claimAskTabs, the rule itself", () => {
  /** The claim on `text`: its tab row, and its key-hint footer. */
  function claim(text: string) {
    const lines = splitLines(parseAnsi(text));
    const texts = lines.map(lineText);
    const header = texts.findIndex((row) => /^\s*Ask {2}/.test(row));
    return claimAskTabs(lines, texts, header, readKeyHintFooter(texts)!);
  }

  it.each(FORMS)("%s as captured: claimed", (form) => {
    expect(claim(raw(form))).not.toBeNull();
  });

  it.each(FORMS)("%s: each broken condition alone refuses the claim", (form) => {
    if (form !== "review") expect(claim(onTabRow(raw(form), (row) => row.replace(/ {3}Submit\s*$/, " \u2026")))).toBeNull();
    const unmarked = claim(onTabRow(raw(form), (row) => row.replaceAll("\u001b[7m", "").replaceAll("\u001b[1;7m", "\u001b[1m")));
    if (form === "review") expect(unmarked).toMatchObject({ submitCurrent: true });
    else expect(unmarked).toBeNull();
    expect(claim(onTabRow(raw(form), secondCurrent[form]))).toBeNull();
    expect(claim(onTabRow(raw(form), (row) => `\n${row}`))).toBeNull();
    expect(claim(secondPointer[form](raw(form)))).toBeNull();
  });
});
