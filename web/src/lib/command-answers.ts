import type { ClaudeCommand } from "@/lib/api";
import type { Scope } from "@/lib/scope";

// The last command list each pane answered, kept while the app is open. The command sheet draws an opening
// from it at once and never waits for a pane it has asked before (components/command-palette.tsx).

/** Panes remembered at most; the one answered longest ago goes first. */
const MAX_PANES = 64;

export interface CommandAnswerOf {
  scope: Scope | undefined;
  paneId: string | undefined;
  instance: string | undefined;
  cwd: string | undefined;
  family: string;
}

/**
 * The key of one pane's list. The machine, session, pane and agent count, and so do the process in the pane and its
 * folder: another project, or a new agent in the same pane, has another list.
 */
export function commandAnswerKey({ scope, paneId, instance, cwd, family }: CommandAnswerOf): string {
  return [scope?.host, scope?.session, paneId, instance, cwd, family].map((part) => part ?? "").join("\0");
}

type Read = () => Promise<readonly ClaudeCommand[]>;

const answers = new Map<string, readonly ClaudeCommand[]>();
const inFlight = new Map<string, Promise<readonly ClaudeCommand[] | null>>();

/** The last good answer of the pane, or undefined when there is none yet or its last read failed. */
export function lastCommandAnswer(key: string): readonly ClaudeCommand[] | undefined {
  return answers.get(key);
}

async function ask(key: string, read: Read): Promise<readonly ClaudeCommand[] | null> {
  try {
    const rows = await read();
    answers.delete(key);
    answers.set(key, rows);
    const oldest = answers.size > MAX_PANES ? answers.keys().next().value : undefined;
    if (oldest !== undefined) answers.delete(oldest);
    return rows;
  } catch {
    answers.delete(key);
    return null;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Asks the pane's machine for its list, with `read`; null on any fault (an older bridge or member, one that
 * does not answer). `key` ({@link commandAnswerKey}) names the pane and what runs in it, so one machine's rows are never another's. An
 * open that comes while the pane is still being asked shares that read. Closing the sheet does not stop
 * it: a slow answer is what the next opening starts from. The read ends at the API's own time limit.
 */
export function askCommands(key: string, read: Read): Promise<readonly ClaudeCommand[] | null> {
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const asked = ask(key, read);
  inFlight.set(key, asked);
  return asked;
}

/** Test-only: forget every answer and every read under way. */
export function __resetCommandAnswers(): void {
  answers.clear();
  inFlight.clear();
}
