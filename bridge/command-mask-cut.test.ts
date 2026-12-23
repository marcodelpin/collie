import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { discoverAgentSkills } from "./agent-skills.ts";
import { discoverClaudeCommands } from "./claude-commands.ts";
import { redactText } from "./redact.ts";

// A key that crosses the length cut of a command's text: the mask runs first, so no part of it stays in clear.

const KEY = `sk-test-placeholder-${"0".repeat(40)}`;
const HEAD = "sk-test";
const crossing = `${"a ".repeat(89)}${KEY}`;
let home = "";

function put(path: string, text: string) {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "collie-mask-cut-"));
  put(".claude/skills/alpha/SKILL.md", `---\ndescription: ${crossing}\nargument-hint: ${crossing}\n---\n`);
  put(".agents/skills/beta/SKILL.md", `---\nname: beta\ndescription: ${crossing}\n---\n`);
  // pi cuts the first line of a prompt with no description at 60 characters.
  put(".pi/agent/prompts/gamma.md", `${"b ".repeat(20)}${KEY}\n`);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

test("Claude Code: masked, then cut to 200", async () => {
  const [row] = await discoverClaudeCommands({ home, cwd: null, configDir: join(home, ".claude"), mask: redactText });
  expect(row?.command).toBe("/alpha");
  for (const text of [row?.description, row?.argHint]) {
    expect(text).toHaveLength(200);
    expect(text).toContain("\u2022");
    expect(text).not.toContain(HEAD);
  }
});

test("another agent's skills and pi's shorter cut: the same", async () => {
  const codex = await discoverAgentSkills("codex", { home, cwd: null, env: {}, mask: redactText });
  const pi = await discoverAgentSkills("pi", { home, cwd: null, env: {}, mask: redactText });
  const gamma = pi.find((row) => row.command === "/gamma");
  expect(gamma?.description).toHaveLength(60);
  for (const row of [codex.find((r) => r.command === "$beta"), gamma]) {
    expect(row?.description).toContain("\u2022");
    expect(row?.description).not.toContain(HEAD);
  }
});

test("with the mask off the text is only cut", async () => {
  const [row] = await discoverClaudeCommands({ home, cwd: null, configDir: join(home, ".claude") });
  expect(row?.description).toHaveLength(200);
  expect(row?.description).toContain(HEAD);
});
