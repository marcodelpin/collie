// Shell mode of an input box (collie-rwq, 2026-12-23): some harnesses paint a bare `!` where the prompt mark was,
// and Enter then runs the box as a shell command instead of sending it to the agent. The frame's text leaves the
// mark out, so an empty box in shell mode reads as an empty box. Whoever types or presses Enter asks here first.

import type { Frame } from "../../web/src/lib/surface/frame.ts";

/** A prompt row in shell mode: a bare `!` stands where the prompt mark was. */
const SHELL_MARK = /^\s*!(?=\s|$)/u;

/** What the mark is read from: the prompt row's place, the box's text, and whether the box shows only a slice of it. */
type MarkedFrame = Pick<Frame, "scrolled"> & { readonly interior: Pick<Frame["interior"], "prompt" | "text"> };

/** How many `!` a text opens with, white space left out. */
const bangs = (text: string): number => /^!*/u.exec(text.replace(/\s+/gu, ""))![0].length;

/**
 * Whether the box is in shell mode. Null where the read cannot say: no box, or a box at its scroll height, whose
 * first row in view may be any row of its text. A box drawn with no prompt mark holds a `!` a person typed as text:
 * then the row opens with no more of them than the text does, and it is no mark.
 */
export function shellMode(texts: readonly string[], frame: MarkedFrame | null): boolean | null {
  if (frame === null || frame.scrolled === true) return null;
  const row = texts[frame.interior.prompt] ?? "";
  return SHELL_MARK.test(row) && bangs(row) > bangs(frame.interior.text);
}

/** Whether a text opens with `!`: the person's own choice of a shell command. */
export function asksForShell(text: string): boolean {
  return text.trimStart().startsWith("!");
}
