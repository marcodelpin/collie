import { describe, expect, test } from "bun:test";

import type { JsonValue } from "../json.ts";
import type { PaneWire } from "../types.ts";
import { parsePeerSnapshot } from "./merge.ts";

// A member's `agentUpdate` on the lead: two versions by shape, compared again here, and nothing else kept.

/** The pane the lead keeps of a member's pane that carries `agentUpdate` (absent when not given). */
function kept(...sent: readonly JsonValue[]): PaneWire {
  const pane = { paneId: "p1", workspaceId: "w1", workspaceLabel: "collie", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", status: "idle", cwd: "/home/you", focused: false, kind: "agent" };
  const [agentUpdate] = sent;
  const row = agentUpdate === undefined ? pane : { ...pane, agentUpdate };
  return parsePeerSnapshot({ sessions: [], agents: [row], shellPanes: [] })!.agents[0]!;
}

describe("a member's agentUpdate", () => {
  test("two versions with an older running one are kept, without any other key", () => {
    expect(kept({ running: "2.1.9", installed: "2.1.10", html: "<b>x</b>" }).agentUpdate).toEqual({ running: "2.1.9", installed: "2.1.10" });
  });

  test("garbage, a script tag and an order that is not older are dropped, and the pane stays", () => {
    const bad: readonly JsonValue[] = [
      null,
      true,
      "2.1.357",
      ["2.1.355", "2.1.357"],
      {},
      { running: "2.1.355" },
      { running: 1, installed: 2 },
      { running: "2.1.355", installed: "<script>alert(1)</script>" },
      { running: "<script>alert(1)</script>", installed: "2.1.357" },
      { running: "2.1.355", installed: `${"9".repeat(500)}.1.1` },
      { running: "2.1.357", installed: "2.1.357" },
      { running: "2.1.358", installed: "2.1.357" },
    ];
    for (const value of bad) {
      const pane = kept(value);
      expect(pane.paneId).toBe("p1");
      expect("agentUpdate" in pane).toBe(false);
    }
  });

  test("an older member sends nothing, and the pane carries no key", () => {
    expect("agentUpdate" in kept()).toBe(false);
  });
});
