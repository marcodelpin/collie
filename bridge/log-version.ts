// THE VERSION A SESSION LOG NAMES FOR ONE PROCESS (`identity.versionLog` of a harness profile).
//
// The second source of bridge/agent-update.ts, for a process whose program file the host does not show: a bridge
// under its standard systemd unit runs in a user namespace of its own, where `/proc/<pid>/exe` of every other
// process is refused. The log is the pane's own, through the journal's adapter and its containment.
//
// A LINE COUNTS ONLY WHEN IT WAS WRITTEN AFTER THE PROCESS STARTED ({@link START_MARGIN_MS} later, at least). A
// session resumed by a newer version still ends with lines of the old one, and a multiplexer can keep naming the
// session of an earlier launch in the same pane: both end before the process began, and both then say nothing.
//
// ONLY LINES OF THE SESSION THE PANE NAMES COUNT. The journal follows a conversation into the log written last,
// which can be a fork open in another pane, with an older program behind it.
//
// THE HIGHEST VERSION STANDS, not the last line's. Two programs can write one log at the same time (a session
// opened twice), and an agent can relaunch itself in place into a newer version. The highest one is at worst too
// new, which hides a mark. One case stays: while the pane's own newer program has written nothing yet, an older
// one that writes the same session gives its version, until the pane's first line.
//
// COST. One `stat` per look, and a tail read of 128 KB only when the file changed since the last look.

import type { JsonValue } from "./json.ts";
import { asRecord, asText, probeTail } from "./journal/cache-probe.ts";
import { adapterFor } from "./journal/registry.ts";
import type { AgentSessionRef, JournalAdapter } from "./journal/types.ts";
import type { Profile, VersionLog } from "../web/src/lib/surface/profile.ts";
import { compareSemver } from "../web/src/lib/semver.ts";

/** How long after the process's start a line must be written: the start is read to the second, and an agent closed a moment before writes its last lines late. */
export const START_MARGIN_MS = 5_000;

/** Three numbers with dots, each at most nine digits. */
export const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;

/** What one look at a log found. The next look at the same process and session takes it back. */
export interface LogLook {
  /** The highest version a line written since the process's start names, or null for none yet. */
  readonly version: string | null;
  /** The file as it was: the same file unchanged is not read again. */
  readonly file: string;
}

/** One look at the log `ref` names, for a process that started at `startMs`. Null: the log could not be read. */
export type LogVersion = (profile: Profile, ref: AgentSessionRef, startMs: number, last: LogLook | null) => Promise<LogLook | null>;

/** The highest version among the lines `session` wrote after `startMs` and its margin, or null. */
export function versionInLines(lines: readonly string[], keys: VersionLog, session: string, startMs: number): string | null {
  let highest: string | null = null;
  for (const line of lines) {
    const version = lineVersion(line, keys, session, startMs + START_MARGIN_MS);
    if (version !== null) highest = higher(highest, version);
  }
  return highest;
}

function lineVersion(line: string, keys: VersionLog, session: string, fromMs: number): string | null {
  if (!line.includes(`"${keys.version}"`)) return null;
  let parsed: JsonValue;
  try {
    // SAFETY: JSON.parse of any text yields a JSON value; both fields are narrowed below.
    parsed = JSON.parse(line) as JsonValue;
  } catch {
    return null;
  }
  const row = asRecord(parsed);
  const version = asText(row?.[keys.version]);
  const at = Date.parse(asText(row?.[keys.time]) ?? "");
  return version !== undefined && VERSION.test(version) && at >= fromMs && row?.[keys.session] === session ? version : null;
}

function higher(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return a ?? b;
  return compareSemver(a, b) < 0 ? b : a;
}

/** {@link LogVersion} over the bridge's journal adapters. Never throws. */
export function createLogVersion(journals: Record<string, JournalAdapter>): LogVersion {
  return async (profile, ref, startMs, last) => {
    const keys = profile.identity.versionLog;
    const source = adapterFor(journals, profile.id)?.source;
    if (keys === undefined || source === undefined) return null;
    try {
      const path = await source.resolve(ref);
      const stat = path === null ? null : await source.stat(path);
      if (stat === null) return null;
      const file = `${path}:${stat.size}:${stat.mtimeMs}`;
      if (last?.file === file) return last;
      const tail = await probeTail(source, ref);
      return tail === null ? null : { version: higher(last?.version ?? null, versionInLines(tail.lines, keys, ref.value, startMs)), file };
    } catch {
      return null;
    }
  };
}
