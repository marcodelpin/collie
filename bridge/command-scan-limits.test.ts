import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { discoverAgentSkills } from "./agent-skills.ts";
import { discoverClaudeCommands, MAX_COMMANDS, MAX_DIR_ENTRIES, MAX_SCAN_OPS, shareScan, type ClaudeCommand, type DiscoveryIo } from "./claude-commands.ts";

// How many entries of a folder the two command scans list, and what they say when a limit cuts.

const number = (i: number) => String(i).padStart(4, "0");

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "collie-scan-limits-"));
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function skills(home: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const dir = join(home, ".claude", "skills", `s${number(i)}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: s${number(i)}\ndescription: number ${String(i)}\n---\n`);
  }
}

/** A disk where `root` holds `count` skill folders and nothing else exists. */
function wideIo(root: string, count: number): DiscoveryIo {
  return {
    realDir: async (dir) => (dir === root ? dir : null),
    hasGit: async () => false,
    list: async (dir) => (dir === root ? Array.from({ length: count }, (_, i) => ({ name: `s${number(i)}`, dir: true })) : null),
    read: async (path) => (path.startsWith(root) ? "---\ndescription: x\n---\n" : null),
  };
}

describe("a folder of hundreds of skills", () => {
  test("300 skills are all listed, and no limit is reported", async () => {
    await withHome(async (home) => {
      await skills(home, 300);
      const warns: string[] = [];
      const warn = (m: string) => void warns.push(m);
      const claude = await discoverClaudeCommands({ home, cwd: null, configDir: join(home, ".claude"), warn });
      expect(claude).toHaveLength(300);
      expect(claude.at(-1)?.command).toBe("/s0299");
      const shared = await discoverAgentSkills("opencode", { home, cwd: null, env: {} }, undefined, warn);
      expect(shared).toHaveLength(300);
      expect(warns).toEqual([]);
    });
  });

  test("a folder over the limit is cut with one line that names it and both counts", async () => {
    await withHome(async (home) => {
      const commands = join(home, ".claude", "commands");
      await mkdir(commands, { recursive: true });
      const total = MAX_DIR_ENTRIES + 6;
      for (let i = 0; i < total; i++) await writeFile(join(commands, `c${number(i)}.txt`), "x");
      const warns: string[] = [];
      const warn = (m: string) => void warns.push(m);
      await discoverClaudeCommands({ home, cwd: null, configDir: join(home, ".claude"), warn });
      await discoverAgentSkills("grok", { home, cwd: null, env: {} }, undefined, warn);
      const line = `${commands} holds ${String(total)} entries, only the first ${String(MAX_DIR_ENTRIES)} by name are listed`;
      expect(warns).toEqual([line, line]);
    });
  });

  test("the bridge's log gets a cut once, not at every open of the list", async () => {
    await withHome(async (home) => {
      const commands = join(home, ".claude", "commands");
      await mkdir(commands, { recursive: true });
      for (let i = 0; i < MAX_DIR_ENTRIES + 1; i++) await writeFile(join(commands, `c${number(i)}.txt`), "x");
      const log = spyOn(console, "warn").mockImplementation(() => {});
      try {
        for (let i = 0; i < 3; i++) await discoverClaudeCommands({ home, cwd: null, configDir: join(home, ".claude") });
        expect(log).toHaveBeenCalledTimes(1);
      } finally {
        log.mockRestore();
      }
    });
  });

  test("the shared budget running out is said once, with the folder and the counts", async () => {
    const root = join("/h", ".claude", "skills");
    const count = MAX_SCAN_OPS + 50;
    const warns: string[] = [];
    const rows = await discoverClaudeCommands({
      home: "/h",
      cwd: null,
      configDir: join("/h", ".claude"),
      io: wideIo(root, count),
      warn: (m) => warns.push(m),
    });
    expect(rows).toHaveLength(MAX_COMMANDS);
    expect(warns).toHaveLength(2);
    // One listing was paid before the reads.
    expect(warns[0]).toContain(`${root}: ${String(MAX_SCAN_OPS - 1)} of its ${String(count)} entries were read`);
    expect(warns[1]).toContain(`${String(MAX_SCAN_OPS - 1)} commands found, only ${String(MAX_COMMANDS)} are listed`);

    const shared: string[] = [];
    await discoverAgentSkills("omp", { home: "/h", cwd: null, env: {} }, wideIo(join("/h", ".agents", "skills"), count), (m) => shared.push(m));
    expect(shared).toHaveLength(2);
    expect(shared[0]).toContain(`of its ${String(count)} entries were read`);
  });
});

describe("shareScan", () => {
  const row: ClaudeCommand = { command: "/alpha", description: "", argHint: "" };

  test("opens that arrive during a scan of the same pane share it; another pane and a later open scan again", async () => {
    let scans = 0;
    const gate = Promise.withResolvers<ClaudeCommand[]>();
    const scan = () => {
      scans += 1;
      return gate.promise;
    };
    const opens = [shareScan("p1", scan), shareScan("p1", scan), shareScan("p1", scan), shareScan("p2", scan)];
    expect(scans).toBe(2);
    gate.resolve([row]);
    expect(await Promise.all(opens)).toEqual([[row], [row], [row], [row]]);
    await shareScan("p1", scan);
    expect(scans).toBe(3);
  });

  test("a scan that fails is not kept", async () => {
    await expect(shareScan("p1", () => Promise.reject(new Error("disk")))).rejects.toThrow("disk");
    expect(await shareScan("p1", () => Promise.resolve([row]))).toEqual([row]);
  });
});
