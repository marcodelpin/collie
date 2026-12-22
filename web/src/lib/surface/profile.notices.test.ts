// The `idle.notices` block of a harness profile (ADR 0109), kept beside profile.test.ts because that file
// sits at the test file size cap (scripts/test-file-size.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject, type JsonValue } from "../json";
import { parseProfile, ProfileError } from "./profile";

const PROFILES_DIR = join(import.meta.dirname, "profiles");

function rawOf(id: string): JsonObject {
  const raw = parseJsonObject(readFileSync(join(PROFILES_DIR, `${id}.json`), "utf8"));
  if (raw === undefined) throw new Error(`${id}.json is not a JSON object`);
  return raw;
}

/** Set (or, with undefined, delete) the value at a path of keys inside a parsed profile. */
function change(raw: JsonObject, path: readonly (string | number)[], value: JsonValue | undefined): JsonObject {
  const copy: JsonObject = JSON.parse(JSON.stringify(raw));
  let node: JsonValue | undefined = copy;
  for (const key of path.slice(0, -1)) {
    node = Array.isArray(node) ? node[Number(key)] : asJsonObject(node)?.[String(key)];
  }
  const last = path.at(-1)!;
  if (Array.isArray(node)) node[Number(last)] = value ?? null;
  else if (value === undefined) delete asJsonObject(node)![String(last)];
  else asJsonObject(node)![String(last)] = value;
  return copy;
}

/** The error a bad file raises, so a test can read the path. */
function failure(raw: JsonValue): ProfileError {
  try {
    parseProfile(raw);
  } catch (error) {
    if (error instanceof ProfileError) return error;
    throw error;
  }
  throw new Error("parseProfile accepted a bad profile");
}

const rawClaude = (): JsonObject => rawOf("claude");
const rawOpencode = (): JsonObject => rawOf("opencode");

describe("the notice heads of a profile (idle.notices)", () => {
  it("checks the notice heads: each compiles and none matches a blank row", () => {
    expect(failure(change(rawClaude(), ["idle", "notices", 0, "head"], "[unclosed")).path).toBe("idle.notices[0].head");
    expect(failure(change(rawClaude(), ["idle", "notices", 0, "head"], "^\\s*$")).path).toBe("idle.notices[0].head");
    expect(failure(change(rawClaude(), ["idle", "notices"], "no list")).path).toBe("idle.notices");
    expect(failure(change(rawClaude(), ["idle", "notices", 0], "no object")).path).toBe("idle.notices[0]");
    expect(parseProfile(rawClaude()).idle.notices).toEqual([
      { head: "^\u2726 (?:Heads up|You should know) \u00b7(?:\\s|$)", body: true },
      {
        head: "^ {2}(?:Heads up|You should know) \u00b7(?:\\s|$)",
        keyRow: "^ {2}1: Learn more {2,}2: Kn[eo]w this already {2,}0: Dismiss$",
        bodyKeyRow: "^ {2}1: Understood {2,}2: Chat in main session {2,}0: Dismiss$",
        gapToasts: [
          "^(?:new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens \u00b7 )?\u2714 Update installed \u00b7 (?:Restart to (?:update|apply)|\\/restart to apply)$",
          "^new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens$",
          "^(?:new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens \u00b7 )?(?:\u25ce \\/[a-z][a-z0-9:_-]+(?: [a-z][a-z0-9\u2026-]+(?: \\(<?\\d+[a-z](?: ?\\d+[a-z])*\\))?| \\(<?\\d+[a-z](?: ?\\d+[a-z])*\\)))(?: \u00b7 new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens)?(?: \u00b7 \u2714 Update installed \u00b7 (?:Restart to (?:update|apply)|\\/restart to apply))?$",
        ],
      },
      { head: "^[\u25cf\u23fa] How is Claude doing this session\\? \\(optional\\)$" },
      { head: "^[\u25cf\u23fa] Can Anthropic look at your session transcript to help us improve Claude Code\\?$", letters: true },
      { head: "^\u2726 Dismissed\\.(?=\\s|$)" },
    ]);
    expect(parseProfile(rawOpencode()).idle.notices).toBeUndefined();
  });

  it("accepts `body: true` on a notice head and rejects any other value", () => {
    expect(parseProfile(change(rawClaude(), ["idle", "notices", 2, "body"], true)).idle.notices?.[2]).toEqual({
      head: "^[\u25cf\u23fa] How is Claude doing this session\\? \\(optional\\)$",
      body: true,
    });
    for (const bad of [false, "true", 1, null, {}]) {
      expect(failure(change(rawClaude(), ["idle", "notices", 0, "body"], bad)).path, JSON.stringify(bad)).toBe("idle.notices[0].body");
    }
  });

  it("accepts `letters: true` on a notice head and rejects any other value", () => {
    expect(parseProfile(change(rawClaude(), ["idle", "notices", 2, "letters"], true)).idle.notices?.[2]).toEqual({
      head: "^[\u25cf\u23fa] How is Claude doing this session\\? \\(optional\\)$",
      letters: true,
    });
    for (const bad of [false, "true", 1, null, {}]) {
      expect(failure(change(rawClaude(), ["idle", "notices", 0, "letters"], bad)).path, JSON.stringify(bad)).toBe("idle.notices[0].letters");
    }
  });

  it("accepts a `keyRow` pattern on a notice head that names neither `body` nor `letters`", () => {
    expect(parseProfile(rawClaude()).idle.notices?.[1]?.keyRow).toBe("^ {2}1: Learn more {2,}2: Kn[eo]w this already {2,}0: Dismiss$");
    for (const bad of ["[unclosed", "^\\s*$", 1, null]) {
      expect(failure(change(rawClaude(), ["idle", "notices", 1, "keyRow"], bad)).path, JSON.stringify(bad)).toBe("idle.notices[1].keyRow");
    }
    expect(failure(change(rawClaude(), ["idle", "notices", 1, "body"], true)).path).toBe("idle.notices[1].keyRow");
    expect(failure(change(rawClaude(), ["idle", "notices", 1, "letters"], true)).path).toBe("idle.notices[1].keyRow");
  });

  // ADR 0109, addendum 2026-12-17: the one right-aligned toast a `keyRow` head may stand over.
  it("accepts `gapToasts` beside a `keyRow`: a list of patterns, each compiling and none matching a blank row", () => {
    // The whole toast in its three printed wordings, never a prefix (codex collie-a99gc-r1, claude.json:114).
    // And Claude Code's context hint, alone or before the toast (collie-c1m, live on 2.1.353).
    // And the status pill of 2.1.346, alone or joined with either (upstream issue 927).
    expect(parseProfile(rawClaude()).idle.notices?.[1]?.gapToasts).toEqual([
          "^(?:new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens \u00b7 )?\u2714 Update installed \u00b7 (?:Restart to (?:update|apply)|\\/restart to apply)$",
          "^new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens$",
          "^(?:new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens \u00b7 )?(?:\u25ce \\/[a-z][a-z0-9:_-]+(?: [a-z][a-z0-9\u2026-]+(?: \\(<?\\d+[a-z](?: ?\\d+[a-z])*\\))?| \\(<?\\d+[a-z](?: ?\\d+[a-z])*\\)))(?: \u00b7 new task\\? \\/clear to save \\d{1,3}(?:\\.\\d)?[km]? tokens)?(?: \u00b7 \u2714 Update installed \u00b7 (?:Restart to (?:update|apply)|\\/restart to apply))?$",
        ]);
    expect(parseProfile(change(rawClaude(), ["idle", "notices", 1, "gapToasts"], undefined)).idle.notices?.[1]?.gapToasts).toBeUndefined();
    for (const bad of ["no list", [], ["[unclosed"], ["^\\s*$"], [""], [1], null]) {
      expect(failure(change(rawClaude(), ["idle", "notices", 1, "gapToasts"], bad)).path.startsWith("idle.notices[1].gapToasts"), JSON.stringify(bad)).toBe(true);
    }
    expect(failure(change(rawClaude(), ["idle", "notices", 0, "gapToasts"], ["^x"])).path).toBe("idle.notices[0].gapToasts");
    expect(failure(change(rawClaude(), ["idle", "notices", 2, "gapToasts"], ["^x"])).path).toBe("idle.notices[2].gapToasts");
  });
});
