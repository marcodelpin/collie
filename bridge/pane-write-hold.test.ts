import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PANE_WRITE_BUDGET_MS } from "./crew/peer-client.ts";
import { LATE_SEND_MAX_MS } from "./surface/protocol.ts";

test("the front door holds a connection longer than the longest send, a lead's wait for a member and the phone's own limit", () => {
  // A send to an agent that draws late takes up to 16 s, past the 10 s Bun promises an idle connection.
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const limits = [...src.matchAll(/^ {4}idleTimeout: (\d+),$/gmu)].map((m) => Number(m[1]) * 1000);
  expect(limits).toHaveLength(1);
  const api = readFileSync(join(import.meta.dir, "..", "web", "src", "lib", "api.ts"), "utf8");
  const phone = Number(/MUTATION_TIMEOUT_MS = ([\d_]+)/u.exec(api)?.[1]?.replaceAll("_", ""));
  for (const wait of [LATE_SEND_MAX_MS, PANE_WRITE_BUDGET_MS, phone]) expect(limits[0]).toBeGreaterThan(wait);
  // No pane route shortens it again.
  const pane = src.slice(src.indexOf("const paneMatch = pathname.match(PANE_ROUTE);"));
  expect(pane.slice(0, pane.indexOf("await caller.resolve();"))).not.toContain("server.timeout(");
});
