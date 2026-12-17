// Codex review collie-a99gc-r1 (P1 above-prompt-notice.ts:81): the bridge's binding check on a tap of the
// glyph-less Heads up card's Learn more view (fixture claude--v2350-heads-up-no-glyph-learn-more-update-toast,
// 2026-12-17). The card was read over an empty box whose only text is Claude Code's faint suggestion; a
// tap must be refused when, by the bridge's fresh read, that same text stands in the box as a typed draft.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { claudeBuildBlocks } from "../web/src/lib/harness/claude/index.ts";
import type { MenuModel } from "../web/src/lib/harness/menu-model.ts";
import { verifyPromptBinding } from "./prompt-binding.ts";

const FIXTURE = join(import.meta.dir, "..", "web", "src", "fixtures", "panes", "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt");
/** CODEX_R1_STARRED=1: the head drawn with its star (the upstream path), to run this on upstream v1.32.4. */
const STARRED = process.env.CODEX_R1_STARRED === "1";
const CAPTURE = readFileSync(FIXTURE, "utf8");
const RAW = STARRED ? starred(CAPTURE) : CAPTURE;

/** The capture with its head row's two leading spaces drawn as the star and one space, as the starred head reads. */
function starred(raw: string): string {
  const rows = raw.split("\n");
  const head = rows.findIndex((row) => row.startsWith("  ") && row.includes("Heads up \u00b7 "));
  expect(head).toBeGreaterThan(0);
  rows[head] = `\u2726 ${rows[head]!.slice(2)}`;
  return rows.join("\n");
}
const FAINT = "\u001b[2m";

/** The card the phone lifts off `raw`. */
function cardOf(raw: string): MenuModel {
  const cards = claudeBuildBlocks(splitLines(parseAnsi(raw))).flatMap((b) => (b.kind === "menu" ? [b.menu] : []));
  expect(cards.length).toBe(1);
  return cards[0]!;
}

/** The capture with the box's faint suggestion drawn as typed text: the same words, no faint attribute. */
function typedDraft(raw: string): string {
  const rows = raw.split("\n");
  const box = rows.findLastIndex((row) => row.includes("\u276f") && row.includes(FAINT));
  expect(box).toBeGreaterThan(0);
  rows[box] = rows[box]!.replace(FAINT, "");
  return rows.join("\n");
}

describe("the notice card's binding (codex collie-a99gc-r1, above-prompt-notice.ts:81)", () => {
  test("control: the unchanged read accepts the card's binding", () => {
    const card = cardOf(RAW);
    expect(verifyPromptBinding(RAW, card.signature, card.styledSignature).ok).toBe(true);
  });

  test("the faint suggestion turned into a typed draft with the same words refuses the binding", () => {
    const card = cardOf(RAW);
    const fresh = typedDraft(RAW);
    expect(verifyPromptBinding(fresh, card.signature, card.styledSignature).ok).toBe(false);
  });
});
