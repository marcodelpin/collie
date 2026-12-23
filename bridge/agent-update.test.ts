import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadProfiles, type Profile } from "../web/src/lib/surface/profile.ts";
import { AgentUpdateTracker, agentUpdateOf, canRestartNow, createInstalledVersion, INSTALLED_LOOK_MS, memberAgentUpdate, PANE_LOOK_MS, PANE_RETRY_MS, versionInPath } from "./agent-update.ts";
import { hostFor } from "./host.ts";
import { procProbe, profileBinaries, startFromStat, type ForegroundOutcome, type ProcessProbe } from "./pane-binary.ts";
import { createBinaryLocator } from "./surface/binary-version.ts";

const claude = loadProfiles().get("claude")!;
const codex = loadProfiles().get("codex")!;
const DIR = "/home/op/.local/share/claude/versions";

describe("versionInPath: the version a program's own path carries", () => {
  test("the native install, and the same file once an update removed it", () => {
    expect(versionInPath(claude, `${DIR}/2.1.355`)).toBe("2.1.355");
    expect(versionInPath(claude, `${DIR}/2.1.355 (deleted)`)).toBe("2.1.355");
  });

  test("a wrapper, an npm install and a harness that declares no path say nothing", () => {
    expect(versionInPath(claude, "/home/op/.local/bin/claude")).toBeNull();
    expect(versionInPath(claude, "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js")).toBeNull();
    expect(versionInPath(claude, `${DIR}/2.1.355/helper`)).toBeNull();
    expect(versionInPath(codex, `${DIR}/2.1.355`)).toBeNull();
  });
});

describe("agentUpdateOf: a mark only for an older running version", () => {
  test("older, across a digit's length too", () => {
    expect(agentUpdateOf("2.1.355", "2.1.357")).toEqual({ running: "2.1.355", installed: "2.1.357" });
    expect(agentUpdateOf("2.1.9", "2.1.10")).toEqual({ running: "2.1.9", installed: "2.1.10" });
  });

  test("equal, newer and unknown make none", () => {
    expect(agentUpdateOf("2.1.357", "2.1.357")).toBeUndefined();
    expect(agentUpdateOf("2.1.10", "2.1.9")).toBeUndefined();
    expect(agentUpdateOf(null, "2.1.357")).toBeUndefined();
    expect(agentUpdateOf("2.1.355", null)).toBeUndefined();
  });
});

describe("canRestartNow: a person can close the session and lose nothing", () => {
  const job = { id: "job-1", label: "", command: "make", startedAt: "2026-12-23T08:00:00Z" };

  test("only a settled status", () => {
    expect((["idle", "done", "working", "blocked", "unknown"] as const).filter((status) => canRestartNow({ status }))).toEqual(["idle", "done"]);
  });

  test("not while a subagent, a job or named work runs; an ended job does not count", () => {
    expect(canRestartNow({ status: "idle", pendingWork: true })).toBe(false);
    expect(canRestartNow({ status: "idle", subagents: [{ agentId: "a1", description: "look" }] })).toBe(false);
    expect(canRestartNow({ status: "idle", subagents: [] })).toBe(true);
    expect(canRestartNow({ status: "idle", jobs: [{ ...job, exitCode: 0, endedAt: "2026-12-23T08:01:00Z" }, job] })).toBe(false);
    expect(canRestartNow({ status: "idle", jobs: [{ ...job, exitCode: 0, endedAt: "2026-12-23T08:01:00Z" }] })).toBe(true);
  });
});

describe("memberAgentUpdate: a member's claim, by shape", () => {
  test("two versions are kept, and nothing beside them", () => {
    expect(memberAgentUpdate({ running: "2.1.355", installed: "2.1.357", note: "x" })).toEqual({ running: "2.1.355", installed: "2.1.357" });
  });

  test("anything else is dropped, and the order is judged again", () => {
    for (const bad of [
      undefined,
      null,
      "2.1.357",
      ["2.1.355", "2.1.357"],
      {},
      { running: "2.1.355" },
      { running: 2, installed: 3 },
      { running: "2.1.355", installed: "<script>alert(1)</script>" },
      { running: "2.1.355", installed: "2.1.357<script>" },
      { running: "2.1.355", installed: "2.1.357\n" },
      { running: "2.1.355", installed: `2.1.${"9".repeat(400)}` },
      { running: "2.1.357", installed: "2.1.355" },
      { running: "2.1.357", installed: "2.1.357" },
    ]) {
      expect(memberAgentUpdate(bad)).toBeUndefined();
    }
  });
});

/** A host with one table of processes, a clock and a count of every read. */
function rig(options: { readonly installed?: string | null } = {}) {
  let clock = 1_000_000;
  const procs = new Map<number, { start: string; exe: string; argv: readonly string[] }>();
  const panes = new Map<string, number>();
  const reads = { foreground: 0, exe: 0 };
  let fail = false;
  const probe: ProcessProbe = {
    cmdlineOf: (pid) => procs.get(pid)?.argv ?? null,
    exeOf: (pid) => {
      reads.exe += 1;
      return procs.get(pid)?.exe ?? null;
    },
    cwdOf: () => null,
    startOf: (pid) => procs.get(pid)?.start ?? null,
  };
  const foreground = async (paneId: string): Promise<ForegroundOutcome> => {
    reads.foreground += 1;
    if (fail) return { ok: false };
    const pid = panes.get(paneId);
    const argv = pid === undefined ? undefined : procs.get(pid)?.argv;
    return { ok: true, value: pid === undefined || argv === undefined ? [{ argv: ["-bash"] }] : [{ argv, pid }] };
  };
  const tracker = new AgentUpdateTracker({ foreground, binaries: profileBinaries, probe, installed: () => (options.installed === undefined ? "2.1.357" : options.installed), now: () => clock });
  return {
    tracker,
    reads,
    pass: (ms: number) => (clock += ms),
    failing: (on: boolean) => (fail = on),
    run: (paneId: string, pid: number, version: string, start = "100", argv: readonly string[] = ["claude"]) => {
      procs.set(pid, { start, exe: version.startsWith("/") ? version : `${DIR}/${version}`, argv });
      panes.set(paneId, pid);
    },
    end: (paneId: string) => {
      procs.delete(panes.get(paneId) ?? -1);
      panes.delete(paneId);
    },
  };
}
const listed = [{ paneId: "p1", agent: "claude" }];

describe("AgentUpdateTracker: which panes run an older agent", () => {
  test("an older process is marked; an equal or newer one is not", async () => {
    const r = rig();
    r.run("p1", 11, "2.1.355 (deleted)");
    r.run("p2", 12, "2.1.357");
    r.run("p3", 13, "2.1.400");
    await r.tracker.refresh(["p1", "p2", "p3"].map((paneId) => ({ paneId, agent: "claude" })));
    expect(r.tracker.get("p1")).toEqual({ running: "2.1.355", installed: "2.1.357" });
    expect(r.tracker.get("p2")).toBeUndefined();
    expect(r.tracker.get("p3")).toBeUndefined();
  });

  test("a wrapper path, an unknown installed version and another harness make no mark", async () => {
    const wrapper = rig();
    wrapper.run("p1", 11, "/opt/tools/claude");
    await wrapper.tracker.refresh(listed);
    expect(wrapper.tracker.get("p1")).toBeUndefined();

    const unknown = rig({ installed: null });
    unknown.run("p1", 11, "2.1.355");
    await unknown.tracker.refresh(listed);
    expect(unknown.tracker.get("p1")).toBeUndefined();

    const other = rig();
    other.run("p1", 11, "2.1.355", "100", ["codex"]);
    await other.tracker.refresh([{ paneId: "p1", agent: "codex" }]);
    expect(other.reads.foreground).toBe(0);
    expect(other.tracker.get("p1")).toBeUndefined();
  });

  test("the pane is looked at once a minute, and the version is read on each poll", async () => {
    const r = rig();
    r.run("p1", 11, "2.1.355");
    for (let poll = 0; poll < 10; poll += 1) {
      await r.tracker.refresh(listed);
      r.pass(1_500);
    }
    expect(r.reads.foreground).toBe(1);
    r.pass(PANE_LOOK_MS);
    await r.tracker.refresh(listed);
    expect(r.reads.foreground).toBe(2);
    expect(r.tracker.get("p1")?.running).toBe("2.1.355");
  });

  test("a reused pid is another process: its version is read again at once", async () => {
    const r = rig();
    r.run("p1", 11, "2.1.355", "100");
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")).toBeDefined();
    r.run("p1", 11, "2.1.357", "900");
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")).toBeUndefined();
  });

  // Measured with Claude Code 2.1.357 after a renderer switch: the same pid and start time, and argv[0] is the
  // program file of the version in place of `claude`.
  test("an agent that relaunched itself in place keeps its mark, now and at the next update", async () => {
    const r = rig();
    r.run("p1", 11, "2.1.355");
    await r.tracker.refresh(listed);
    r.run("p1", 11, "2.1.355", "100", [`${DIR}/2.1.355`]);
    r.pass(PANE_LOOK_MS);
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")?.running).toBe("2.1.355");
    // A bridge that starts later meets the relaunched process first.
    const late = rig();
    late.run("p1", 11, "2.1.355", "100", [`${DIR}/2.1.355`, "--continue"]);
    await late.tracker.refresh(listed);
    expect(late.tracker.get("p1")?.running).toBe("2.1.355");
  });

  test("a relaunch into the new version takes the mark away on the next poll, whatever its argv", async () => {
    for (const argv of [["claude"], [`${DIR}/2.1.357`]]) {
      const r = rig();
      r.run("p1", 11, "2.1.355");
      await r.tracker.refresh(listed);
      expect(r.tracker.get("p1")).toBeDefined();
      r.run("p1", 11, "2.1.357", "100", argv);
      r.pass(1_500);
      await r.tracker.refresh(listed);
      expect(r.tracker.get("p1")).toBeUndefined();
    }
  });

  test("a program whose argv alone looks like the agent's file, or whose pid is not proven, is none", async () => {
    const r = rig();
    r.run("p1", 11, "/usr/bin/sleep", "100", [`${DIR}/2.1.355`]);
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")).toBeUndefined();
    const probe: ProcessProbe = { cmdlineOf: () => ["other"], exeOf: () => `${DIR}/2.1.355`, cwdOf: () => null, startOf: () => "100" };
    const foreground = async (): Promise<ForegroundOutcome> => ({ ok: true, value: [{ argv: [`${DIR}/2.1.355`], pid: 11 }] });
    const unproven = new AgentUpdateTracker({ foreground, binaries: profileBinaries, probe, installed: () => "2.1.357" });
    await unproven.refresh(listed);
    expect(unproven.get("p1")).toBeUndefined();
  });

  test("the mark goes with the process, and a pane with none is asked again only after a pause", async () => {
    const r = rig();
    r.run("p1", 11, "2.1.355");
    await r.tracker.refresh(listed);
    r.end("p1");
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")).toBeUndefined();
    const asked = r.reads.foreground;
    await r.tracker.refresh(listed);
    expect(r.reads.foreground).toBe(asked);
    r.pass(PANE_RETRY_MS);
    r.run("p1", 12, "2.1.356");
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")?.running).toBe("2.1.356");
  });

  test("a failed read keeps what is known; a pane that went is forgotten", async () => {
    const r = rig();
    r.run("p1", 11, "2.1.355");
    await r.tracker.refresh(listed);
    r.failing(true);
    r.pass(PANE_LOOK_MS);
    await r.tracker.refresh(listed);
    expect(r.tracker.get("p1")).toBeDefined();
    await r.tracker.refresh([]);
    expect(r.tracker.get("p1")).toBeUndefined();
  });

  test("no foreground read: nothing is known and nothing is asked", async () => {
    const tracker = new AgentUpdateTracker({ foreground: undefined, binaries: profileBinaries, probe: procProbe(hostFor("darwin")), installed: () => "2.1.357" });
    await tracker.refresh(listed);
    expect(tracker.get("p1")).toBeUndefined();
    expect(procProbe(hostFor("darwin")).startOf?.(process.pid)).toBeNull();
  });
});

describe.skipIf(process.platform !== "linux")("a real process", () => {
  test("its version is read from /proc, also after an update removed its file", async () => {
    const root = mkdtempSync(join(tmpdir(), "collie-running-"));
    const versions = join(root, "claude", "versions");
    mkdirSync(versions, { recursive: true });
    const file = join(versions, "2.1.355");
    copyFileSync("/bin/sleep", file);
    const child = Bun.spawn([file, "30"], { argv0: "claude", stdout: "ignore", stderr: "ignore" });
    try {
      const probe = procProbe(hostFor("linux"));
      while (probe.exeOf(child.pid) !== file) await new Promise((done) => setTimeout(done, 5));
      rmSync(file);
      const foreground = async (): Promise<ForegroundOutcome> => ({ ok: true, value: [{ argv: ["claude", "30"], pid: child.pid }] });
      const tracker = new AgentUpdateTracker({ foreground, binaries: profileBinaries, probe, installed: () => "2.1.357" });
      await tracker.refresh(listed);
      expect(probe.exeOf(child.pid)).toEndWith(" (deleted)");
      expect(tracker.get("p1")).toEqual({ running: "2.1.355", installed: "2.1.357" });
      child.kill();
      await child.exited;
      await tracker.refresh(listed);
      expect(tracker.get("p1")).toBeUndefined();
    } finally {
      child.kill();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createInstalledVersion: the version the login PATH's binary leads to", () => {
  const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 5));

  test("follows the real link, and sees it change while the bridge runs", async () => {
    const home = mkdtempSync(join(tmpdir(), "collie-installed-"));
    try {
      const versions = join(home, "share/claude/versions");
      const bin = join(home, "bin");
      mkdirSync(versions, { recursive: true });
      mkdirSync(bin);
      for (const version of ["2.1.355", "2.1.357"]) writeFileSync(join(versions, version), "", { mode: 0o755 });
      symlinkSync(join(versions, "2.1.355"), join(bin, "claude"));
      let clock = 0;
      const locate = createBinaryLocator({ env: { PATH: bin }, host: hostFor("linux"), loginPath: async () => bin });
      const installed = createInstalledVersion({ locate, probe: procProbe(hostFor("linux")), now: () => clock });
      installed(claude);
      await settle();
      // `realpath` needs no /proc, so this reads the same on every POSIX host.
      expect(installed(claude)).toBe("2.1.355");
      symlinkSync(join(versions, "2.1.357"), join(bin, "next"));
      renameSync(join(bin, "next"), join(bin, "claude"));
      expect(installed(claude)).toBe("2.1.355");
      clock += INSTALLED_LOOK_MS;
      installed(claude);
      await settle();
      expect(installed(claude)).toBe("2.1.357");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("looks once a minute however often it is asked, and a search that throws reads as unknown", async () => {
    let looks = 0;
    const locate = async (_profile: Profile): Promise<string | null> => {
      looks += 1;
      throw new Error("no shell");
    };
    const installed = createInstalledVersion({ locate, probe: { realpathOf: (path) => path }, now: () => 0 });
    for (let i = 0; i < 20; i += 1) installed(claude);
    await settle();
    expect(installed(claude)).toBeNull();
    expect(looks).toBe(1);
  });
});

describe("startFromStat: the start time of a process", () => {
  test("counts after the program's name, which may hold spaces and brackets", () => {
    const rest = Array.from({ length: 30 }, (_, i) => String(i + 3)).join(" ");
    expect(startFromStat(`42 (a) b (c) ${rest}`)).toBe("22");
    expect(startFromStat("42 (x) S 1")).toBeNull();
  });
});
