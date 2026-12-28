import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { verifyPromptBinding } from "../../../../../bridge/prompt-binding";
import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { liftDialog } from "../../surface/lift";
import { stripSgr } from "../../surface/plain";
import { DIALOG_CONTRACT } from "../dialog-contract";
import { buildBlocks } from "../index";

// Two tabs of one form with the same question and the same options (collie-9r3, F2). The highlight moves between
// the phone's check and the bridge's write, and every word on the screen stays the same. The bridge must refuse
// the key: it would answer the other question.

const ESC = String.fromCodePoint(27);
const mark = (label: string) => `${ESC}[7m ${label} ${ESC}[0m`;
const open = (label: string) => ` ${label} `;
const HINTS = "\u2191/\u2193 to navigate \u00b7 \u2190/\u2192 to switch \u00b7 enter to select \u00b7 esc to cancel";
const MANY_HINTS = "\u2191/\u2193 to navigate \u00b7 \u2190/\u2192 to switch \u00b7 space to toggle \u00b7 esc to cancel";

const PICK_ONE = ["  Go ahead?", "  \u276f 1. Yes", "    2. No", "    3. Type something else", "", `  ${HINTS}`];
const PICK_MANY = ["  Which ones?", "  \u276f 1. [ ] Ham", "    2. [ ] Corn", "    3. [ ] Type something else", "       Submit", "", `  ${MANY_HINTS}`];

/** The form with tab `current` marked, its tab row ending in `tail`. */
function screen(current: 0 | 1 | null, tail: string, body: string[]): string {
  const tabs = ["Phone", "Tablet"].map((label, i) => (i === current ? mark(label) : open(label))).join(" ");
  return ["\u25cf Two questions.", "", "\u2500".repeat(100), `  ${ESC}[1mAsk ${ESC}[0m${tabs} ${tail}`, "", ...body].join("\n");
}
const cards = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" }).filter((b) => b.kind !== "raw");

/** What a tap on the screen's card sends the bridge to bind to. */
function bound(text: string): { kind: Block["kind"]; region: string; styled: string | undefined } {
  const card = cards(text)[0];
  if (card?.kind === "wizard") return { kind: card.kind, region: DIALOG_CONTRACT.wizard.region(card.wizard), styled: DIALOG_CONTRACT.wizard.styled?.(card.wizard) };
  if (card?.kind === "multi-select") return { kind: card.kind, region: DIALOG_CONTRACT["multi-select"].region(card.multi), styled: DIALOG_CONTRACT["multi-select"].styled?.(card.multi) };
  if (card?.kind === "prompt-select") return { kind: card.kind, region: DIALOG_CONTRACT["prompt-select"].region(card.prompt), styled: DIALOG_CONTRACT["prompt-select"].styled?.(card.prompt) };
  throw new Error(`no card of a question: ${card?.kind}`);
}

const FORMS = [
  ["pick one", "wizard", " Submit ", PICK_ONE],
  ["pick many", "multi-select", " Submit ", PICK_MANY],
  ["pick one, the tabs cut", "prompt-select", " \u2026", PICK_ONE],
] as const;

describe("two tabs with the same question: the tap binds the tab it was made on", () => {
  it.each(FORMS)("%s", (_name, kind, tail, body) => {
    const first = screen(0, tail, [...body]);
    const second = screen(1, tail, [...body]);
    expect(stripSgr(first)).toBe(stripSgr(second));
    const tap = bound(first);
    expect(tap.kind).toBe(kind);
    expect(verifyPromptBinding(first, tap.region, tap.styled)).toEqual({ ok: true, styled: "checked" });
    expect(verifyPromptBinding(second, tap.region, tap.styled)).toEqual({ ok: false, reason: "style_not_found" });
  });

  it.each(FORMS)("%s: a tap from a notification is another ask on the other tab", (_name, _kind, tail, body) => {
    const hashOf = (current: 0 | 1) => liftDialog(cards(screen(current, tail, [...body])))?.hash;
    expect(hashOf(0)).toBeDefined();
    expect(hashOf(0)).not.toBe(hashOf(1));
  });

  it.each(FORMS)("%s: a read that marks no tab offers no answer", (_name, _kind, tail, body) => {
    const kinds = cards(stripSgr(screen(0, tail, [...body]))).map((b) => b.kind);
    expect(kinds).toHaveLength(1);
    for (const answering of ["prompt-select", "wizard", "multi-select"]) expect(kinds).not.toContain(answering);
  });
});

describe("the captured forms of 2.1.358", () => {
  const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
  it.each(["open--w56", "open--w428", "field-typed--w56", "multi-option--w56", "multi-field--w56", "revisit--w428", "review--w56"])("%s: the bound rows are found in the same screen", (state) => {
    const text = readFileSync(join(PANES, `claude--v2358-ask-tabs-${state}.txt`), "utf8");
    const tap = bound(text);
    expect(verifyPromptBinding(text, tap.region, tap.styled)).toEqual({ ok: true, styled: "checked" });
  });
});
