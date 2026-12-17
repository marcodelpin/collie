// Codex review collie-a99gc-r2 (2026-12-17, P2 frame.ts:986) on the glyph-less Heads up card: the band over
// the notice let an interruption the transcript scrolled past end a newer dialog or running turn. The
// search for a stopped row counts the rows over the notice, never the notice's own.

import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import type { EdgeKind } from "../../surface/edges";
import { foldSurface, type SurfaceInput } from "../../surface/fold";
import { requireProfile } from "../../surface/profile";
import { claudeBuildBlocks } from "./index";

const IDLE = requireProfile("claude").idle;
const OFFER = "  1: Learn more   2: Knew this already   0: Dismiss";
const STOPPED = "  \u23bf  Interrupted \u00b7 What should Claude do instead?";
const PLAIN_HEAD = "  Heads up \u00b7 A tip";

const toLines = (rows: readonly string[]): StyledLine[] => splitLines(parseAnsi(rows.join("\n")));

/** A plain idle pane: `above`, then an empty box, then the statusline. */
function pane(above: readonly string[]): StyledLine[] {
  const rule = "\u2500".repeat(60);
  return toLines([...above, rule, "\u276f ", rule, "  model \u00b7 ctx 3%"]);
}

const cardsOf = (screen: StyledLine[]): number => claudeBuildBlocks(screen).filter((b) => b.kind === "menu").length;

describe("codex collie-a99gc-r2, frame.ts:986: an old interruption over a glyph-less notice", () => {
  const FILLER = ["\u25cf one", "  two", "  three", "  four", "  five", "  six"];
  const CONTINUED = ["  first", "  second", "  third"];

  /** The Surface two seconds after `kind`, on a screen that did not change. */
  function afterEdge(kind: EdgeKind, rows: StyledLine[]) {
    const read = (seq: number, at: number): SurfaceInput => ({ seq, source: "screen", at, revision: 1, rows, ask: null });
    const log: SurfaceInput[] = [read(1, 1_000), { seq: 2, source: "edge", at: 2_000, kind }, read(3, 4_000)];
    return foldSurface(log, { idle: IDLE, pollMs: 2_000 }).surface;
  }

  for (const [name, wrap] of [["a one-row title", []], ["a title of three more rows", CONTINUED]] as const) {
    const screenWith = (newer: readonly string[]) => pane([STOPPED, ...newer, "", PLAIN_HEAD, ...wrap, OFFER, ""]);

    it(`six newer rows between them keep the dialog, under ${name}`, () => {
      expect(cardsOf(screenWith(FILLER))).toBe(1);
      expect(afterEdge("dialog", screenWith(FILLER)).modal).toBe("unreadable");
    });

    it(`six newer rows between them keep the running turn, under ${name}`, () => {
      expect(afterEdge("prompt", screenWith(FILLER)).turn).toBe("running");
    });

    it(`an interruption inside the six rows over the head still ends the blocks, under ${name}`, () => {
      expect(afterEdge("dialog", screenWith(FILLER.slice(0, 5))).modal).toBe("none");
      expect(afterEdge("prompt", screenWith(FILLER.slice(0, 5))).turn).toBe("idle");
    });
  }
});
