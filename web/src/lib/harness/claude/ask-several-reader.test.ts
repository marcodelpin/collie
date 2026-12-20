import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block } from "../../blocks";
import { buildBlocks } from "../index";
import { stripSgr } from "../../surface/plain";

// What the reader of a form with several questions takes for its rows (collie-4as, codex s2-r1). The rows of a
// typed answer are text, never an option, a box or a review answer; a review shows every row it read and never
// offers Submit as if every question were answered when it cannot tell; prose that looks like a form is no form.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (state: string): string => readFileSync(join(PANES_DIR, `claude--v2-1-353-ask-several-${state}--w120.txt`), "utf8");
const blocksOf = (text: string): Block[] => buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" });

/** Every label a card offers to tap. */
function labelsOf(text: string): string[] {
  return blocksOf(text).flatMap((b) => {
    if (b.kind === "multi-select") return b.multi.phase === "checkbox" ? b.multi.options.map((o) => o.label) : [];
    if (b.kind === "prompt-select") return b.prompt.options.map((o) => o.label);
    if (b.kind === "wizard" && b.wizard.phase === "question") return b.wizard.options.map((o) => o.label);
    return [];
  });
}

describe("the rows of a form with several questions", () => {
  it("a numbered checklist typed into a pick-many answer is text, never a box", () => {
    const text = raw("many-on-field").replace("\u001b[2mType something else", "My list\n           1. [ ] Medium\n           2. [ ] Tall");
    expect(stripSgr(text)).toContain("2. [ ] Tall");
    const labels = labelsOf(text);
    expect(labels).not.toContain("Medium");
    expect(labels).not.toContain("Tall");
  });

  it("an answer row of the review that wrapped onto a warning sign stays in its answer", () => {
    const text = raw("review").replace("Day:    \u001b[0mFriday", "Day:    \u001b[0mFriday\n          \u26a0 except holidays");
    expect(stripSgr(text)).toContain("\u26a0 except holidays");
    const review = blocksOf(text).find((b) => b.kind === "wizard" && b.wizard.phase === "review");
    if (review === undefined) return;
    if (review.kind !== "wizard" || review.wizard.phase !== "review") throw new Error("not a review");
    expect(review.wizard.answers.find((a) => a.question === "Day")?.answer).toContain("except holidays");
  });

  it("a review with a row it cannot place shows no card rather than hide the row", () => {
    const text = raw("review").replace("Day:    \u001b[0mFriday", "Day:    \u001b[0mFriday\n  Note: the team is away");
    expect(stripSgr(text)).toContain("  Note: the team is away");
    expect(blocksOf(text).some((b) => b.kind === "wizard" && b.wizard.phase === "review")).toBe(false);
    expect(labelsOf(text)).not.toContain("Submit answers");
  });

  it("a review whose tab row was cut, with a question open, offers no Submit", () => {
    const text = stripSgr(raw("review"))
      .replace(/ {2}Ask {2}Color .*/, "  Ask  Color \u2714   Size \u2026")
      .replace(/( {2}Size: {3})Small/, "$1")
      .replace(/Friday(?=\s*\n\s*\n)/, "Why not Friday?");
    expect(labelsOf(text)).not.toContain("Submit answers");
  });

  it("form-like prose with no pointer is no form", () => {
    const prose = [
      "\u25cf Here is how the manual puts it:",
      "",
      "\u2500".repeat(100),
      "  Ask  Color   Day   Submit",
      "",
      "  Example",
      "    1. Red",
      "    2. Green",
      "",
      "The manual says press Enter to select a color.",
    ].join("\n");
    for (const text of [prose, prose.replace("Ask  Color", "Ask  \u001b[7mColor\u001b[27m")]) expect(labelsOf(text)).toEqual([]);
  });
});
