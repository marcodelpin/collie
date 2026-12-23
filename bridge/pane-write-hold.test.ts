import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("a send and a key press hold their connection before a lead forwards them", () => {
  // A send to an agent that draws late takes up to 16 s, past the 10 s Bun promises an idle connection.
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const at = src.indexOf("const paneMatch = pathname.match(PANE_ROUTE);");
  const held = src.indexOf('if (req.method === "POST" && (action === "reply" || action === "keys")) server.timeout(req, PANE_WRITE_ROUTE_BUDGET_S);', at);
  expect(at).toBeGreaterThan(0);
  expect(held).toBeGreaterThan(at);
  expect(held).toBeLessThan(src.indexOf("await caller.resolve();", at));
});
