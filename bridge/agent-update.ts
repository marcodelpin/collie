// A SESSION THAT RUNS AN OLDER AGENT THAN THE ONE INSTALLED (`PaneWire.agentUpdate`). An agent that updates
// itself replaces the program on disk, and a session already open keeps the old one until a person restarts it.
// The phone says so with a word. It is information: nothing here alerts, sorts, or types into a pane.
//
// THE WORD COMES ONLY WHEN THE SESSION CAN BE CLOSED ({@link canRestartNow}): the agent has settled and nothing
// it started is still running. A machine decides this for its own panes; a crew lead passes the result on.
//
// BOTH VERSIONS COME FROM FILE PATHS, and no version command runs. Some harnesses install each version as a file
// of its own that carries the version in its path; the profile says which, and where (`identity.versionPath`).
// The running version is the path of the process's executable (`/proc/<pid>/exe`), the installed one the path the
// harness's binary on the login PATH resolves to. A harness whose profile names no such path, a wrapper, an npm
// install and a host with no `/proc` all give "unknown", and unknown never makes a mark.
//
// WHAT IT COSTS. A tracker rides the state engine's poll, fired and not awaited, and the snapshot reads its answer
// from memory. A pane's process is looked up at once when none is known, then once per {@link PANE_LOOK_MS} (a
// pane that shows none: {@link PANE_RETRY_MS}). Every poll checks two small things per known process: its start
// time, so a pid that ended or was given to another process loses its version at once, and the link to its
// executable, because an agent may relaunch itself in place: the same pid and start time, another program file. The installed path is followed at most once per {@link INSTALLED_LOOK_MS}.

import { asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import { compareSemver } from "../web/src/lib/semver.ts";
import { findProfile, loadProfiles, type Profile } from "../web/src/lib/surface/profile.ts";
import type { JsonValue } from "./json.ts";
import type { ForegroundProcess } from "./journal/types.ts";
import { paneHarnessOf, provenPid, type ForegroundRead, type ProcessProbe } from "./pane-binary.ts";
import type { AgentView } from "./types.ts";

/** The version a pane's agent runs, and the newer one installed on the pane's machine. */
export interface AgentUpdate {
  readonly running: string;
  readonly installed: string;
}

/** How often a pane whose process is known is looked at again: another agent may stand in front of it. */
export const PANE_LOOK_MS = 60_000;
/** How soon a pane that showed no process of its agent is looked at again. */
export const PANE_RETRY_MS = 10_000;
/** How often the installed binary's link is followed again. */
export const INSTALLED_LOOK_MS = 60_000;

/** Three numbers with dots, each at most nine digits. The length cap of what a member may send, too. */
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
/** What Linux puts after the path of an executable whose file is gone. */
const DELETED = / \(deleted\)$/;

/** The version `path` carries by the profile's own expression, or null. */
export function versionInPath(profile: Profile, path: string): string | null {
  const source = profile.identity.versionPath;
  if (source === undefined) return null;
  const version = new RegExp(source, "u").exec(path.replace(DELETED, ""))?.groups?.["version"];
  return version !== undefined && VERSION.test(version) ? version : null;
}

/** The mark for two versions: only when both are known and the running one is older. */
export function agentUpdateOf(running: string | null | undefined, installed: string | null | undefined): AgentUpdate | undefined {
  if (running === null || running === undefined || installed === null || installed === undefined) return undefined;
  if (!VERSION.test(running) || !VERSION.test(installed)) return undefined;
  return compareSemver(running, installed) < 0 ? { running, installed } : undefined;
}

/** What {@link canRestartNow} reads of a pane's row. */
export type RestartFacts = Pick<AgentView, "status" | "subagents" | "jobs" | "pendingWork">;

/**
 * Whether a person can close this session now and lose nothing: its status is `idle` or `done`, no subagent and
 * no background job runs, and the agent names no work it waits for. A job that ended stays on the row for some
 * minutes and does not count.
 */
export function canRestartNow(pane: RestartFacts): boolean {
  if (pane.status !== "idle" && pane.status !== "done") return false;
  if (pane.pendingWork === true || (pane.subagents?.length ?? 0) > 0) return false;
  return pane.jobs?.some((job) => job.endedAt === undefined) !== true;
}

/**
 * A crew member's `agentUpdate`, read again by the lead: two versions by shape, compared again here. Anything else
 * is dropped, which is what an older member sends (CREW_PROTOCOL.md, "A pane may carry `agentUpdate`").
 */
export function memberAgentUpdate(value: JsonValue | undefined): AgentUpdate | undefined {
  const record = asJsonObject(value);
  return agentUpdateOf(asJsonString(record?.running), asJsonString(record?.installed));
}

/** The installed version of a harness, from memory; a call starts a new look when the last one is old. */
export type InstalledVersion = (profile: Profile) => string | null;

export interface InstalledVersionDeps {
  /** The harness's binary as the login shell finds it, or null (bridge/surface/binary-version.ts). */
  readonly locate: (profile: Profile) => Promise<string | null>;
  readonly probe: Pick<ProcessProbe, "realpathOf">;
  readonly now?: () => number;
}

interface InstalledLook {
  version: string | null;
  at: number;
}

export function createInstalledVersion(deps: InstalledVersionDeps): InstalledVersion {
  const now = deps.now ?? (() => Date.now());
  const known = new Map<string, InstalledLook>();
  const look = async (profile: Profile, entry: InstalledLook): Promise<void> => {
    const file = await deps.locate(profile).catch(() => null);
    const real = file === null ? null : (deps.probe.realpathOf?.(file) ?? null);
    entry.version = real === null ? null : versionInPath(profile, real);
  };
  return (profile) => {
    const hit = known.get(profile.id);
    if (hit !== undefined && now() - hit.at < INSTALLED_LOOK_MS) return hit.version;
    // The last version stands while the new look runs.
    const entry: InstalledLook = { version: hit?.version ?? null, at: now() };
    known.set(profile.id, entry);
    void look(profile, entry);
    return entry.version;
  };
}

/** A pane as the poll lists it. */
export interface TrackedPane {
  readonly paneId: string;
  readonly agent: string;
}

export interface AgentUpdateDeps {
  /** The pane's foreground read, or undefined where the multiplexer has none: then every version is unknown. */
  readonly foreground: ForegroundRead | undefined;
  readonly binaries: () => ReadonlyMap<string, string>;
  readonly probe: ProcessProbe;
  readonly installed: InstalledVersion;
  readonly now?: () => number;
}

/** A process that runs a pane's agent. `start` tells a reused pid from the process it was read for. */
interface AgentProcess {
  readonly pid: number;
  readonly start: string;
  readonly version: string | null;
}

interface TrackedEntry {
  readonly profile: Profile;
  process: AgentProcess | null;
  /** When the pane's foreground was last read, or null before the first read. */
  lookedAt: number | null;
}

/** One session's panes and the version each one's agent runs. */
export class AgentUpdateTracker {
  private readonly panes = new Map<string, TrackedEntry>();
  private busy = false;

  constructor(private readonly deps: AgentUpdateDeps) {}

  /** One poll's agent panes. Never throws; a refresh still running makes the next one only drop what ended. */
  async refresh(listed: readonly TrackedPane[]): Promise<void> {
    const { foreground } = this.deps;
    if (foreground === undefined) return;
    this.reconcile(listed);
    // Asked on the poll too, so the answer is fresh when a phone opens after an hour.
    for (const { profile } of this.panes.values()) this.deps.installed(profile);
    if (this.busy) return;
    this.busy = true;
    try {
      // One pane at a time: the multiplexer answers one small question, never a burst of them.
      for (const [paneId, entry] of this.panes) {
        if (this.due(entry)) await this.look(paneId, entry, foreground);
      }
    } finally {
      this.busy = false;
    }
  }

  /** The pane's mark, from memory, or undefined. */
  get(paneId: string): AgentUpdate | undefined {
    const entry = this.panes.get(paneId);
    const running = entry?.process?.version ?? null;
    return entry === undefined || running === null ? undefined : agentUpdateOf(running, this.deps.installed(entry.profile));
  }

  /** Drops the panes that went or hold another agent, and every process that ended. */
  private reconcile(listed: readonly TrackedPane[]): void {
    const profiles = new Map<string, Profile>();
    for (const pane of listed) {
      const profile = findProfile(loadProfiles(), pane.agent);
      if (profile?.identity.versionPath !== undefined) profiles.set(pane.paneId, profile);
    }
    for (const [paneId, entry] of this.panes) {
      if (profiles.get(paneId)?.id !== entry.profile.id) this.panes.delete(paneId);
      else if (entry.process !== null && this.startOf(entry.process.pid) !== entry.process.start) {
        entry.process = null;
        entry.lookedAt = null;
      } else if (entry.process !== null) entry.process = this.versioned(entry, entry.process);
    }
    for (const [paneId, profile] of profiles) {
      if (!this.panes.has(paneId)) this.panes.set(paneId, { profile, process: null, lookedAt: null });
    }
  }

  private due(entry: TrackedEntry): boolean {
    return entry.lookedAt === null || this.now() - entry.lookedAt >= (entry.process === null ? PANE_RETRY_MS : PANE_LOOK_MS);
  }

  private async look(paneId: string, entry: TrackedEntry, foreground: ForegroundRead): Promise<void> {
    entry.lookedAt = this.now();
    const read = await foreground(paneId).catch(() => ({ ok: false }) as const);
    // A read that failed says nothing: a process already known stands while it lives.
    if (!read.ok) return;
    const found = paneHarnessOf(read.value, this.deps.binaries(), this.deps.probe);
    const pid = found === null ? this.relaunchedPid(entry.profile, read.value) : found.harness === entry.profile.id ? found.process.pid : undefined;
    const start = pid === undefined ? null : this.startOf(pid);
    if (pid === undefined || start === null) {
      entry.process = null;
      return;
    }
    entry.process = this.versioned(entry, { pid, start, version: null });
  }

  /** The process with the version its executable carries now. The same object when nothing changed. */
  private versioned(entry: TrackedEntry, process: AgentProcess): AgentProcess {
    const exe = this.deps.probe.exeOf(process.pid);
    const version = exe === null ? null : versionInPath(entry.profile, exe);
    return version === process.version ? process : { ...process, version };
  }

  /**
   * The pid of an agent that relaunched itself in place, for a foreground no argv names an agent in: its first
   * word is then the versioned program file, not the harness's binary name. It counts only when the pid is proven
   * and its executable is a file of the profile's own `versionPath`.
   */
  private relaunchedPid(profile: Profile, processes: readonly ForegroundProcess[]): number | undefined {
    const { probe } = this.deps;
    return processes.map((process) => provenPid(process, probe)).find((pid) => pid !== undefined && versionInPath(profile, probe.exeOf(pid) ?? "") !== null);
  }

  private startOf(pid: number): string | null {
    return this.deps.probe.startOf?.(pid) ?? null;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
