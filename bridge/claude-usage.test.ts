import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { discoverClaudeCommands } from "./claude-commands.ts";
import type { JsonValue } from "./json.ts";
import { MAX_USAGE_BYTES, rankByUse, readSkillUsage } from "./claude-usage.ts";

// The counts come from `.claude.json`, which holds account data: every case that feeds a file also
// plants this marker in it and looks for it in what comes out.

const PLANTED = "PLANTED_ACCOUNT_VALUE";

interface Sandbox {
  base: string;
  home: string;
  configDir: string;
}

async function withHome(run: (box: Sandbox) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), "collie-usage-"));
  const home = join(base, "home");
  const configDir = join(home, ".claude");
  await mkdir(configDir, { recursive: true });
  try {
    await run({ base, home, configDir });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

async function read(box: Sandbox) {
  const warns: string[] = [];
  const usage = await readSkillUsage({ home: box.home, configDir: box.configDir, warn: (m) => warns.push(m) });
  expect(JSON.stringify([...usage])).not.toContain(PLANTED);
  expect(warns.join("\n")).not.toContain(PLANTED);
  return { usage: Object.fromEntries(usage), warns };
}

const doc = (skillUsage: JsonValue) =>
  JSON.stringify({ oauthAccount: { emailAddress: PLANTED }, projects: { [PLANTED]: {} }, skillUsage });

describe("readSkillUsage", () => {
  test("adds the two files up by name and keeps the later use", async () => {
    await withHome(async (box) => {
      await writeFile(join(box.configDir, ".claude.json"), doc({ go: { usageCount: 3, lastUsedAt: 900 }, res: { usageCount: 1, lastUsedAt: 5 } }));
      await writeFile(join(box.home, ".claude.json"), doc({ go: { usageCount: 4, lastUsedAt: 200 }, "p:a": { usageCount: 2, lastUsedAt: 7 } }));
      expect(await read(box)).toEqual({
        usage: { go: { count: 7, lastUsedAt: 900 }, res: { count: 1, lastUsedAt: 5 }, "p:a": { count: 2, lastUsedAt: 7 } },
        warns: [],
      });
    });
  });

  test("no file at all is a quiet nothing, and one path named twice is read once", async () => {
    await withHome(async (box) => {
      expect(await read(box)).toEqual({ usage: {}, warns: [] });
      await writeFile(join(box.home, ".claude.json"), doc({ go: { usageCount: 4, lastUsedAt: 1 } }));
      expect((await read({ ...box, configDir: box.home })).usage).toEqual({ go: { count: 4, lastUsedAt: 1 } });
    });
  });

  test("a file above the settings limit still counts; one above its own limit is skipped and named", async () => {
    await withHome(async (box) => {
      const path = join(box.home, ".claude.json");
      const padded = (size: number) => `{"padding":"${PLANTED}${"x".repeat(size)}","skillUsage":{"go":{"usageCount":1,"lastUsedAt":1}}}`;
      await writeFile(path, padded(400 * 1024));
      expect(await read(box)).toEqual({ usage: { go: { count: 1, lastUsedAt: 1 } }, warns: [] });
      await writeFile(path, padded(MAX_USAGE_BYTES));
      expect(await read(box)).toEqual({
        usage: {},
        warns: [`${path} exceeds ${String(MAX_USAGE_BYTES)} bytes; its use counts are ignored`],
      });
    });
  });

  test("a broken file is named without its text, and the other file still counts", async () => {
    await withHome(async (box) => {
      const path = join(box.configDir, ".claude.json");
      // The parser quotes the word it stops at, so its message may not reach the log.
      await writeFile(path, `{"token": ${PLANTED}}`);
      await writeFile(join(box.home, ".claude.json"), doc({ go: { usageCount: 1, lastUsedAt: 1 } }));
      const got = await read(box);
      expect(got.usage).toEqual({ go: { count: 1, lastUsedAt: 1 } });
      expect(got.warns).toEqual([`${path} could not be parsed; its use counts are ignored`]);
    });
  });

  test("odd shapes count nothing: entries, numbers, names, and the key itself", async () => {
    await withHome(async (box) => {
      const path = join(box.home, ".claude.json");
      await writeFile(
        path,
        doc({
          text: PLANTED,
          list: [1],
          nothing: null,
          negative: { usageCount: -1, lastUsedAt: 1 },
          worded: { usageCount: "12", lastUsedAt: 1 },
          [`${PLANTED} with spaces`]: { usageCount: 5, lastUsedAt: 1 },
          undated: { usageCount: 2, lastUsedAt: PLANTED, extra: PLANTED },
        }),
      );
      expect(await read(box)).toEqual({ usage: { undated: { count: 2, lastUsedAt: 0 } }, warns: [] });
      for (const odd of [PLANTED, [PLANTED], 7, null]) {
        await writeFile(path, doc(odd));
        expect(await read(box)).toEqual({ usage: {}, warns: [] });
      }
      await writeFile(path, JSON.stringify([PLANTED]));
      expect(await read(box)).toEqual({ usage: {}, warns: [] });
    });
  });

  test.skipIf(process.platform === "win32")("a link that leaves the home is not followed", async () => {
    await withHome(async (box) => {
      await writeFile(join(box.base, "outside.json"), doc({ go: { usageCount: 1, lastUsedAt: 1 } }));
      await symlink(join(box.base, "outside.json"), join(box.home, ".claude.json"));
      expect(await read(box)).toEqual({ usage: {}, warns: [] });
    });
  });
});

describe("rankByUse", () => {
  const row = (command: string) => ({ command, description: "", argHint: "" });

  test("ranks by count, then by the last use, and leaves an unused row as it was", () => {
    const rows = [row("/a"), row("/b"), row("/c"), row("/d")];
    const ranked = rankByUse(
      rows,
      new Map([
        ["b", { count: 2, lastUsedAt: 10 }],
        ["c", { count: 9, lastUsedAt: 1 }],
        ["d", { count: 2, lastUsedAt: 20 }],
      ]),
    );
    expect(ranked).toEqual([row("/a"), { ...row("/b"), usedRank: 3 }, { ...row("/c"), usedRank: 1 }, { ...row("/d"), usedRank: 2 }]);
  });

  test("a used command that is gone from the disk adds no row and takes no rank", () => {
    const ranked = rankByUse(
      [row("/kept")],
      new Map([
        ["gone", { count: 99, lastUsedAt: 1 }],
        ["kept", { count: 1, lastUsedAt: 1 }],
      ]),
    );
    expect(ranked).toEqual([{ ...row("/kept"), usedRank: 1 }]);
  });

  test("real disk: a skill hidden from the model is the person's own and is ranked, and nothing else of the file is in the rows or the log", async () => {
    await withHome(async (box) => {
      const dir = join(box.configDir, "skills", "wrap-up");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), "---\nname: wrap-up\ndescription: End\ndisable-model-invocation: true\n---\n");
      await writeFile(join(box.home, ".claude.json"), doc({ "wrap-up": { usageCount: 7, lastUsedAt: 5 } }));
      const log = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const rows = await discoverClaudeCommands({ home: box.home, cwd: null, configDir: box.configDir });
        expect(rankByUse(rows, await readSkillUsage(box))).toEqual([{ command: "/wrap-up", description: "End", argHint: "", usedRank: 1 }]);
        expect(log).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
      }
    });
  });
});
