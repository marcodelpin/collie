// A SEND THAT TRIES AGAIN BY ITSELF. An agent can stop drawing for a minute or more while it works, and the bridge then
// answers `refused` with the cause `not_drawing`: its probe never showed, was taken back, and nothing of the message was
// typed. That is the one answer after which the same text may go again without the person, because there is nothing of it
// in the pane that a second send could double. The composer waits, sends the same text as a new request, and stops at the
// first other answer, at the person's next act, or when the time is up.

/** The pause between an answer and the next try. Each try already looks at the pane for several seconds. */
export const AUTO_SEND_GAP_MS = 4_000;

/** No try starts later than this after the person's own tap. */
export const AUTO_SEND_FOR_MS = 90_000;

/** A text waiting for its next try. */
export interface AutoSend {
  readonly line: string;
  /** The time (ms) after which no try starts. */
  readonly until: number;
  readonly timer: ReturnType<typeof setTimeout>;
}
