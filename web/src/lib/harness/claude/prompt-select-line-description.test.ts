import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines } from "../../blocks";
import { buildBlocks } from "../index";

// A question or a description that is made of line characters (collie-9r3, F1). The reader took such a row for the
// dialog's border, lost the `Ask` header above it, and sent an Enter behind the digit: the digit answers on this
// form, so the Enter landed on the next screen.

const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const LINE = "\u2500".repeat(8);
const stripped = (name: string) =>
  splitLines(parseAnsi(readFileSync(join(PANES, name), "utf8")))
    .map((line) => line.segments.map((s) => s.text).join(""))
    .join("\n");
/** The captured form with the pointer on its text row, and the same form with it on the first option. */
const onField = stripped("claude--v2358-ask-single-field--w428.txt");
const single = onField
  .replace("\u276f 3. Kiwi", "  3. Type something else")
  .replace("  1. Apple", "\u276f 1. Apple")
  .replace("enter to submit \u00b7 ctrl+g to edit in Vim", "enter to select");
/** The pick-one card of a screen, as the app builds it. */
const read = (text: string) => {
  const block = buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" }).find((b) => b.kind === "prompt-select");
  return block?.kind === "prompt-select" ? block.prompt : undefined;
};

const CASES = [
  ["the description of the first option", single.replace("       Red", `       ${LINE}`)],
  ["the description of the last option", single.replace("       Green", `       ${LINE}`)],
  ["both descriptions", single.replace("       Red", `       ${LINE}`).replace("       Green", `       ${LINE}`)],
  ["a row of the question", single.replace("Pick the one you like best.", LINE)],
  ["a question row with no gutter", single.replace("\u2502 Pick the one you like best.", LINE)],
] as const;

describe("a row of line characters inside the ask form", () => {
  it.each(CASES)("%s: the digit goes alone and the header still tells the question", (_where, text) => {
    expect(text).not.toBe(single);
    const model = read(text);
    expect(model?.options.map((o) => o.keys)).toEqual([["1"], ["2"]]);
    expect(model?.coreSignature).toContain("Ask \u00b7 Fruit");
    expect(model?.feedback).toMatchObject({ purpose: "answer", text: "", focused: false });
  });

  it.each(CASES)("%s: no card of the screen sends an Enter", (_where, text) => {
    for (const block of buildBlocks(splitLines(parseAnsi(text)), { agent: "claude" })) {
      if (block.kind === "prompt-select") for (const o of block.prompt.options) expect(o.keys).not.toContain("Enter");
    }
  });

  it("the pointer on the text row: the same card", () => {
    const model = read(onField.replace("       Red", `       ${LINE}`));
    expect(model?.options.map((o) => o.keys)).toEqual([["1"], ["2"]]);
    expect(model?.feedback).toMatchObject({ purpose: "answer", text: "Kiwi", focused: true });
  });

  it("a header that is not read leaves the digit alone", () => {
    const model = read(single.replace("  Ask \u00b7 Fruit", "  Something new"));
    for (const o of model?.options ?? []) expect(o.keys).not.toContain("Enter");
  });

  it("a border of a newer panel is not stepped over", () => {
    const rows = single.split("\n");
    const at = rows.findIndex((row) => row.includes("2. Pear"));
    rows.splice(at, 0, "\u2500".repeat(56), "  Another panel");
    expect(read(rows.join("\n"))?.coreSignature ?? "").not.toContain("Ask \u00b7 Fruit");
  });

  it("the older form keeps its Enter", () => {
    expect(read(stripped("claude--select-menu.txt"))?.options[0]?.keys).toEqual(["1", "Enter"]);
    expect(read(stripped("claude-lab--ask-single-v2296--w40.txt"))?.options[0]?.keys).toEqual(["1", "Enter"]);
  });
});
