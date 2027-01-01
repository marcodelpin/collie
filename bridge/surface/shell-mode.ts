// Shell mode of an input box (collie-rwq, 2026-12-23): some harnesses paint a bare `!` where the prompt mark was,
// and Enter then runs the box as a shell command instead of sending it to the agent. The frame's text leaves the
// mark out, so an empty box in shell mode reads as an empty box. Whoever types or presses Enter asks here first.

import type { Frame } from "../../web/src/lib/surface/frame.ts";

/**
 * Whether the box is in shell mode. Null where the read cannot say: no box, or a box scrolled past its prompt row.
 * The mark is the frame's own ({@link Frame.shellMark}): what the profile's prompt anchor took in front of the
 * draft. A count of the `!` on the row against those of the text took the mark for a draft's own one (collie-5i5).
 */
export function shellMode(frame: Pick<Frame, "anchorsHit" | "shellMark"> | null): boolean | null {
  if (frame === null || !frame.anchorsHit.includes("prompt")) return null;
  return frame.shellMark === true;
}

/** Whether a text opens with `!`: the person's own choice of a shell command. */
export function asksForShell(text: string): boolean {
  return text.trimStart().startsWith("!");
}
