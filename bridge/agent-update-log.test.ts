// The running version where the host hides a process's executable (a bridge under its standard systemd unit):
// `exeOf` answers null, and the session log names the version (bridge/agent-update.ts, bridge/log-version.ts).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentUpdateTracker, LOG_LOOK_MS } from "./agent-update.ts";
import { claudeJournal, ClaudeTranscriptSource } from "./journal/claude.ts";
import { createStartClock } from "./journal/process-start.ts";
import type { AgentSessionRef } from "./journal/types.ts";
import { createLogVersion, START_MARGIN_MS } from "./log-version.ts";
import { profileBinaries, type ForegroundOutcome, type ProcessProbe } from "./pane-binary.ts";

const START = Date.parse("2026-12-23T10:00:00.000Z");
const FIRST: AgentSessionRef = { kind: "id", value: "11111111-1111-4111-8111-111111111111" };
const SECOND: AgentSessionRef = { kind: "id", value: "22222222-2222-4222-8222-222222222222" };
const DIR = "/home/op/.local/share/claude/versions";

const line = (version: string, afterStartMs: number, session: AgentSessionRef = FIRST): string => JSON.stringify({ type: "user", sessionId: session.value, version, timestamp: new Date(START + afterStartMs).toISOString() });

/** One pane, its process, its logs on a real disk, and a count of the log reads. */
async function withPane(run: (rig: ReturnType<typeof rigIn>) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "collie-log-version-"));
  try {
    await run(rigIn(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** What the host and the multiplexer say of the pane now; a test changes it between polls. */
interface PaneState {
  argv: readonly string[];
  start: string;
  exe: string | null;
  session: AgentSessionRef | undefined;
  startMs: number | null;
}

function rigIn(root: string) {
  const folder = join(root, "-work");
  mkdirSync(folder, { recursive: true });
  let clock = 1_000_000;
  const state: PaneState = { argv: ["claude"], start: "100", exe: null, session: FIRST, startMs: START };
  const reads = { foreground: 0, resolve: 0 };
  const claude = claudeJournal([root]);
  const source = new ClaudeTranscriptSource([root]);
  const resolve = source.resolve.bind(source);
  source.resolve = async (ref) => {
    reads.resolve += 1;
    return resolve(ref);
  };
  const journals = { claude: { ...claude, source } };
  const probe: ProcessProbe = { cmdlineOf: () => state.argv, exeOf: () => state.exe, cwdOf: () => null, startOf: () => state.start };
  const foreground = async (): Promise<ForegroundOutcome> => {
    reads.foreground += 1;
    return { ok: true, value: [{ argv: [...state.argv], pid: 11 }] };
  };
  const tracker = new AgentUpdateTracker({
    foreground,
    binaries: profileBinaries,
    probe,
    installed: () => "2.1.357",
    log: { version: createLogVersion(journals), startMs: () => state.startMs },
    now: () => clock,
  });
  const poll = async (): Promise<string | undefined> => {
    const pane = { paneId: "p1", agent: "claude" };
    await tracker.refresh([state.session === undefined ? pane : { ...pane, agentSession: state.session }]);
    return tracker.get("p1")?.running;
  };
  return {
    state,
    reads,
    poll,
    later: async (): Promise<string | undefined> => {
      clock += LOG_LOOK_MS;
      return poll();
    },
    pass: (ms: number) => (clock += ms),
    log: (ref: AgentSessionRef, ...lines: string[]) => writeFileSync(join(folder, `${ref.value}.jsonl`), `${lines.join("\n")}\n`),
  };
}

describe("a hidden executable: the version comes from the session log", () => {
  test("a line written since the start marks an older session, on the first poll", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.356", 60_000));
      expect(await r.poll()).toBe("2.1.356");
    }));

  test("a log older than the process says nothing: a session resumed by a newer version", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", -60_000), line("2.1.355", 0), line("2.1.355", START_MARGIN_MS - 1));
      expect(await r.poll()).toBeUndefined();
      r.log(FIRST, line("2.1.355", -60_000), line("2.1.357", 60_000));
      expect(await r.later()).toBeUndefined();
    }));

  test("a reference that still names an earlier launch says nothing, and the right one is read at once", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", -10_000));
      r.log(SECOND, line("2.1.356", 60_000, SECOND));
      expect(await r.poll()).toBeUndefined();
      r.state.session = SECOND;
      expect(await r.poll()).toBe("2.1.356");
    }));

  test("no log, no session, no start time or a line that names no version: no mark", () =>
    withPane(async (r) => {
      expect(await r.poll()).toBeUndefined();
      r.log(FIRST, '{"type":"mode"}', "{broken", '{"version":"2.1.355"}', '{"version":"2.1.355","timestamp":"soon"}', line("2.1.355-beta", 60_000), JSON.stringify({ message: { version: "2.1.355" }, timestamp: new Date(START + 60_000).toISOString() }));
      expect(await r.later()).toBeUndefined();
      r.log(FIRST, line("2.1.355", 60_000));
      r.state.startMs = null;
      expect(await r.later()).toBeUndefined();
      r.state.startMs = START;
      r.state.session = undefined;
      expect(await r.later()).toBeUndefined();
      r.state.session = FIRST;
      expect(await r.later()).toBe("2.1.355");
    }));

  test("the highest version since the start stands when two programs write one log", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.357", 60_000), line("2.1.355", 61_000));
      expect(await r.poll()).toBeUndefined();
    }));

  test("a relaunch in place: the versioned first word answers before the log does", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", 60_000));
      expect(await r.poll()).toBe("2.1.355");
      r.state.argv = [`${DIR}/2.1.357`, "--continue"];
      expect(await r.poll()).toBeUndefined();
      // A bridge that starts later meets it as it is now, and an update after that marks it again.
      r.state.argv = [`${DIR}/2.1.356`];
      r.pass(LOG_LOOK_MS * 2);
      expect(await r.poll()).toBe("2.1.356");
    }));

  test("another process under the same pid starts from nothing", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", 60_000));
      expect(await r.poll()).toBe("2.1.355");
      r.state.start = "900";
      r.state.startMs = START + 120_000;
      expect(await r.poll()).toBeUndefined();
    }));

  test("an executable the host shows answers alone, and no log is opened", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", 60_000));
      r.state.exe = `${DIR}/2.1.357`;
      expect(await r.poll()).toBeUndefined();
      r.state.exe = "/opt/tools/claude";
      expect(await r.later()).toBeUndefined();
      expect(r.reads.resolve).toBe(0);
    }));

  test("a line of another session in the log says nothing: a fork another pane keeps open on an older version", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", 60_000, SECOND));
      expect(await r.poll()).toBeUndefined();
      r.log(FIRST, line("2.1.355", 60_000, SECOND), line("2.1.356", 61_000));
      expect(await r.later()).toBe("2.1.356");
    }));

  test("ten polls look at the log once and ask the multiplexer once", () =>
    withPane(async (r) => {
      r.log(FIRST, line("2.1.355", 60_000));
      for (let poll = 0; poll < 10; poll += 1) {
        await r.poll();
        r.pass(1_500);
      }
      // The look and the tail read each resolve the reference.
      expect(r.reads).toEqual({ foreground: 1, resolve: 2 });
      r.pass(LOG_LOOK_MS);
      expect(await r.poll()).toBe("2.1.355");
      expect(r.reads.resolve).toBe(3);
    }));
});

describe("createStartClock: a start in ticks as a time, never too early", () => {
  const clock = (btime: number, ownStartMs: number) => createStartClock({ procStat: () => `cpu 1 2\nbtime ${btime}\n`, ownTicks: () => 5_000, ownStartMs: () => ownStartMs });

  test("both clocks agree", () => {
    expect(clock(1_000, 1_050_000)("3000")).toBe(1_030_000);
  });

  test("the later one stands when they do not", () => {
    expect(clock(1_000, 9_050_000)("3000")).toBe(9_030_000);
    expect(clock(8_000, 1_050_000)("3000")).toBe(8_030_000);
  });

  test("no number, no boot time or a read that throws answers null", () => {
    expect(clock(1_000, 1_050_000)("x")).toBeNull();
    expect(createStartClock({ procStat: () => "", ownTicks: () => 1, ownStartMs: () => 1 })("3000")).toBeNull();
    const broken = (): string => {
      throw new Error("no /proc");
    };
    expect(createStartClock({ procStat: broken, ownTicks: () => 1, ownStartMs: () => 1 })("3000")).toBeNull();
  });
});
