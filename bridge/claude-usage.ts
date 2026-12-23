import { join } from "node:path";

import {
  asNumber,
  asObject,
  discoveryDiskIo,
  parseJson,
  warnCutOnce,
  type ClaudeCommand,
  type DiscoveryIo,
} from "./claude-commands.ts";
import type { JsonValue } from "./json.ts";

// Which of the found commands the person uses most, from Claude Code's own count.
//
// Claude Code counts each skill and command it runs under `skillUsage` in `.claude.json`. THAT FILE
// HOLDS ACCOUNT DATA, so this module keeps one rule: it takes that one key, keeps names and two
// numbers per name, and nothing else of the file leaves `readSkillUsage`, not into a row, a log line
// or an error. A parse error is therefore never logged with its own text, which quotes the file.

/** The file grows with every project a person opens: 316 KB is real, so it has its own limit. */
export const MAX_USAGE_BYTES = 4 * 1024 * 1024;
/** Names kept per file; a person has some hundred. */
const MAX_USAGE_NAMES = 2000;
/** A command's name as a row spells it, without the slash. */
const USAGE_NAME = /^[\p{L}\p{N}._:-]{1,120}$/u;

export interface SkillUsage {
  count: number;
  /** Milliseconds since the epoch, 0 when the file does not say. */
  lastUsedAt: number;
}

export interface UsageOptions {
  home: string;
  configDir: string;
  io?: DiscoveryIo;
  /** Told when a file is there but not usable; each message is logged once without it. */
  warn?: (message: string) => void;
}

/** A positive finite number, else 0. */
function amount(value: JsonValue | undefined): number {
  const number = asNumber(value) ?? 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/** The use counts of both files, added up by name; a missing file or an odd entry counts nothing. */
export async function readSkillUsage(opts: UsageOptions): Promise<Map<string, SkillUsage>> {
  const io = opts.io ?? discoveryDiskIo;
  const warn = opts.warn ?? warnCutOnce;
  const out = new Map<string, SkillUsage>();
  const paths = new Set([join(opts.configDir, ".claude.json"), join(opts.home, ".claude.json")]);
  for (const path of paths) {
    const text = await io.read(path, [opts.configDir, opts.home], { maxBytes: MAX_USAGE_BYTES, truncate: false });
    if (text === null) continue;
    if (Buffer.byteLength(text, "utf8") > MAX_USAGE_BYTES) {
      warn(`${path} exceeds ${String(MAX_USAGE_BYTES)} bytes; its use counts are ignored`);
      continue;
    }
    let usage: JsonValue | undefined;
    try {
      usage = asObject(parseJson(text))?.skillUsage;
    } catch {
      warn(`${path} could not be parsed; its use counts are ignored`);
      continue;
    }
    for (const [name, raw] of Object.entries(asObject(usage) ?? {}).slice(0, MAX_USAGE_NAMES)) {
      const entry = asObject(raw);
      const count = amount(entry?.usageCount);
      if (count === 0 || !USAGE_NAME.test(name)) continue;
      const before = out.get(name);
      out.set(name, {
        count: (before?.count ?? 0) + count,
        lastUsedAt: Math.max(before?.lastUsedAt ?? 0, amount(entry?.lastUsedAt)),
      });
    }
  }
  return out;
}

/**
 * The same rows, those with a use carrying `usedRank`: 1 for the most used, ties by the last use, then
 * by name. The rank is counted among the rows alone, so a command that is gone from the disk takes none.
 */
export function rankByUse(rows: readonly ClaudeCommand[], usage: ReadonlyMap<string, SkillUsage>): ClaudeCommand[] {
  const used = rows.flatMap((row) => {
    const use = usage.get(row.command.slice(1));
    return use === undefined ? [] : [{ command: row.command, ...use }];
  });
  used.sort((a, b) => b.count - a.count || b.lastUsedAt - a.lastUsedAt || (a.command < b.command ? -1 : 1));
  const ranks = new Map(used.map((entry, at) => [entry.command, at + 1] as const));
  return rows.map((row) => {
    const usedRank = ranks.get(row.command);
    return usedRank === undefined ? row : { ...row, usedRank };
  });
}
