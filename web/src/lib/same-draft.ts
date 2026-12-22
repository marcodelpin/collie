// Whether the text a send carries is the draft the agent's box already holds (2026-12-23). Take over copies the
// terminal's draft to the phone and leaves the box as it is, so the send that follows meets its own words there.
// The box is read as one line, its rows joined by a space, so white space says nothing: only the other
// characters are compared, all of them and in order.

import type { SendReply } from "@/lib/send-protocol";

type DraftRead = Pick<SendReply, "draftText" | "draftCut">;

const bare = (text: string): string => text.replace(/\s+/gu, "");

/**
 * Whether `text` is the whole draft. The bridge's own read decides; where it could not read the box whole it
 * sends no text, and `takenOver` (what Take over copied, while the terminal still shows it) stands in.
 */
export function isSameDraft(text: string, reply: DraftRead, takenOver: string | null = null): boolean {
  if (reply.draftCut === true) return false;
  const draft = bare(reply.draftText ?? takenOver ?? "");
  return draft.length > 0 && draft === bare(text);
}

/** Whether `text` starts with the whole draft and goes on: the draft, edited on the phone. */
export function startsWithDraft(text: string, reply: DraftRead): boolean {
  if (reply.draftCut === true || reply.draftText === undefined) return false;
  const draft = bare(reply.draftText);
  return draft.length > 0 && bare(text).startsWith(draft);
}
