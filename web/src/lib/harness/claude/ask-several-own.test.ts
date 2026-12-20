import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";

// The text row of a form with several questions (collie-4as, codex s2-r1). Its placeholder is one exact text: an
// answer that only begins like it is an answer, or a retry would paste it a second time. A pointer drawn on two
// rows at once proves nothing about where the keyboard is, so no card is read off such a screen.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (state: string): string => readFileSync(join(PANES_DIR, `claude--v2-1-353-ask-several-${state}--w120.txt`), "utf8");
const blocksOf = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" });

function questionOf(text: string) {
  const card = blocksOf(text).find((b) => b.kind === "wizard" && b.wizard.phase === "question");
  return card?.kind === "wizard" && card.wizard.phase === "question" ? card.wizard : null;
}

describe("the text row of a form with several questions", () => {
  it("reads the placeholder as empty", () => {
    expect(questionOf(raw("first"))?.field?.text).toBe("");
  });

  it("reads an answer that begins like the placeholder as the answer", () => {
    const text = raw("first").replace("3. Type something else", "3. Type something in French");
    expect(questionOf(text)?.field?.text).toBe("Type something in French");
  });

  it("on a pick-many question too: the placeholder is empty, an answer that begins like it is the answer", () => {
    const multiOf = (text: string) => {
      const card = blocksOf(text).find((b) => b.kind === "multi-select");
      return card?.kind === "multi-select" && card.multi.phase === "checkbox" ? card.multi : null;
    };
    expect(multiOf(raw("many-open"))?.field?.text).toBe("");
    const text = raw("many-open").replace("Type something else", "Type something in French");
    expect(text).not.toBe(raw("many-open"));
    expect(multiOf(text)?.field?.text).toBe("Type something in French");
  });

  it("offers no card while the pointer is drawn on an option and on the text row at once", () => {
    // The field owns the keyboard (its own pointer), and a partial redraw also left one on Friday.
    const text = raw("last-on-field").replace("   \u001b[38;5;248m 2. \u001b[39mFriday", "  \u276f\u001b[38;5;248m 2. \u001b[39mFriday");
    expect(text).not.toBe(raw("last-on-field"));
    expect(questionOf(raw("last-on-field"))?.field?.focused).toBe(true);
    expect(questionOf(text)).toBeNull();
  });
});
