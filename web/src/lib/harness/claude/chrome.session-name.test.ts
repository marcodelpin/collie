import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { extractAgentsFooter, extractInputDraft, extractStatusLines, hasInputBox, stripChrome } from "./chrome";
import { lineText } from "./markers";

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const fixtureLines = (name: string): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
const joined = (lines: StyledLine[]): string => lines.map(lineText).join("\n");
const statusText = (lines: StyledLine[]): string[] =>
  extractStatusLines(lines).map((l) => lineText(l).trim());

// Claude Code 2.1.303 writes a named session's name into the box's top edge (`──── 1.23.0 ─`).
describe("a session name in the box's top edge (2.1.303, 160 columns)", () => {
  it("strips the titled box with its statusline and agents panel, and never keeps the name as transcript", () => {
    for (const state of ["working", "idle", "draft", "survey"]) {
      const lines = fixtureLines(`claude--v2303-titled-edge-${state}--w160.txt`);
      const kept = joined(stripChrome(lines));
      expect(hasInputBox(lines), state).toBe(true);
      expect(kept, state).not.toContain("1.23.0");
      expect(kept, state).not.toContain("bypass permissions");
      expect(kept, state).toContain("Update installed");
      expect(statusText(lines), state).toHaveLength(3);
      expect(extractAgentsFooter(lines), state).toHaveLength(4);
    }
  });

  it("reads the draft under the titled edge, without the name", () => {
    expect(extractInputDraft(fixtureLines("claude--v2303-titled-edge-draft--w160.txt"))).toBe("ok merge the five, running the crew update now");
    expect(extractInputDraft(fixtureLines("claude--v2303-titled-edge-idle--w160.txt"))).toBeNull();
  });
});
