// `identity.versionPath` of a harness profile (bridge/agent-update.ts), kept beside profile.test.ts because that
// file sits at the test file size cap (scripts/test-file-size.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject, type JsonValue } from "../json";
import { loadProfiles, parseProfile } from "./profile";

/** Claude's own profile with another `versionPath`. */
function withPath(value: JsonValue): JsonObject {
  const raw = parseJsonObject(readFileSync(join(import.meta.dirname, "profiles", "claude.json"), "utf8"))!;
  asJsonObject(raw["identity"])!["versionPath"] = value;
  return raw;
}

describe("a version in the program's path (identity.versionPath)", () => {
  it("one profile declares it today", () => {
    const declared = [...loadProfiles().values()].filter((profile) => profile.identity.versionPath !== undefined);
    expect(declared.map((profile) => profile.id)).toEqual(["claude"]);
  });

  it("an expression without the group `version`, a broken one or no string at all is refused", () => {
    expect(parseProfile(withPath("/x/(?<version>\\d+)$")).identity.versionPath).toBe("\\/x\\/(?<version>\\d+)$");
    expect(() => parseProfile(withPath("/x/\\d+$"))).toThrow(/identity\.versionPath/);
    expect(() => parseProfile(withPath("/x/(?<version>"))).toThrow(/identity\.versionPath/);
    expect(() => parseProfile(withPath(true))).toThrow(/identity\.versionPath/);
  });
});
