import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxOk } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView, SnapshotResponse } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";

// `agentUpdate` through the real front door: the snapshot reads the session's answer per pane, from memory, and a
// pane with nothing to say carries no key.

function part<T>(impl: Partial<T>): T {
  // SAFETY: the snapshot route asks these parts for the members given here and nothing else.
  return impl as T;
}

const BASE = { workspaceId: "w1", workspaceLabel: "w1", workspaceNumber: 1, tabId: "w1:t1", focused: false, cwd: "/tmp", agent: "claude", kind: "agent", status: "idle" } as const;
const agents: AgentView[] = [
  { ...BASE, paneId: "w1:p1" },
  { ...BASE, paneId: "w1:p2" },
  { ...BASE, paneId: "w1:done", status: "done" },
  { ...BASE, paneId: "w1:working", status: "working" },
  { ...BASE, paneId: "w1:blocked", status: "blocked" },
  { ...BASE, paneId: "w1:unknown", status: "unknown" },
  { ...BASE, paneId: "w1:waits", pendingWork: true },
  { ...BASE, paneId: "w1:subagent" },
];
const MARK = { running: "2.1.355", installed: "2.1.357" };

const factory = (): SessionParts => ({
  herdr: part<SessionParts["herdr"]>({
    mux: "herdr",
    capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
    listSessions: () => Promise.resolve(muxOk([])),
  }),
  engine: part<SessionParts["engine"]>({
    current: () => ({ agents, shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
    noteAttention: () => undefined,
    stop: () => undefined,
  }),
  poker: part<SessionParts["poker"]>({ stop: () => undefined }),
  notifications: part<SessionParts["notifications"]>({ clearAll: () => undefined }),
  agentUpdate: (paneId) => (paneId === "w1:p2" ? undefined : MARK),
});

describe("agentUpdate on the snapshot", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-agent-update-"));
  let url = "";
  let token = "";
  let stop: () => void = () => undefined;

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    token = (await pairing.enrolApproved("phone")).token;
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the snapshot route reads `status()` only.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog(() => undefined),
      activity: new ActivityLedger(cfg),
      subagents: { get: (pane) => (pane.paneId === "w1:subagent" ? [{ agentId: "a1", description: "look" }] : undefined) },
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
    });
    url = `http://127.0.0.1:${String(server.port)}/api/snapshot`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const snapshot = async (): Promise<SnapshotResponse> => {
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    // SAFETY: the bridge's own snapshot body, as its type names it.
    return (await res.json()) as SnapshotResponse;
  };

  test("rides on the pane that needs a restart, and on no other", async () => {
    const body = await snapshot();
    const row = (paneId: string) => body.agents.find((pane) => pane.paneId === paneId)!;
    expect(row("w1:p1").agentUpdate).toEqual(MARK);
    expect("agentUpdate" in row("w1:p2")).toBe(false);
  });

  test("rides only while the session can be closed, and the reason stays on the bridge", async () => {
    const body = await snapshot();
    expect(body.agents.filter((pane) => pane.agentUpdate !== undefined).map((pane) => pane.paneId)).toEqual(["w1:p1", "w1:done"]);
    expect(JSON.stringify(body)).not.toContain("pendingWork");
  });
});
