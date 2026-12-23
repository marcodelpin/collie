// The local door on the real front door, for the door's tests: `startServer` with stub parts and a
// `DoorSocket` on a scratch state folder. One agent pane, `w1:p1`, shows a dialog. Not a test file.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { HOST } from "../host.ts";
import { AuditLog } from "../audit.ts";
import { loadConfig } from "../config.ts";
import type { CrewLead } from "../crew/lead.ts";
import { asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import type { JsonValue } from "../json.ts";
import { declareCapabilities } from "../mux/capabilities.ts";
import { muxOk } from "../mux/types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { AgentView } from "../types.ts";
import type { UpdateMonitor } from "../update.ts";
import type { TricksSurface } from "../tricks/service.ts";
import { DoorSocket, doorSocketPath, type DoorHandler } from "./listener.ts";
import { markDoor, runAsDoor, type DoorCaller } from "./mark.ts";
import { loadPeerReader } from "./peer.ts";
import { DOOR_HOST } from "./routes.ts";

/** A part with exactly the named methods. */
export function plainPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes these tests call ask the adapter for `mux`, `capabilities`, `listSessions` and
  // `writeKeys` and read every other adapter method as optional; they ask the engine for `current`,
  // `noteAttention` and `noteInput`, and the rest of the parts only for `stop` and `clearAll`.
  return impl as T;
}

const PANE_BASE = { workspaceId: "w1", workspaceLabel: "w1", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", kind: "agent", focused: false, cwd: "/tmp" } as const;
const DIALOG_PANE = { ...PANE_BASE, paneId: "w1:p1", status: "blocked" } satisfies Partial<AgentView>;

export interface Rig {
  readonly sock: string;
  /** The front door's own address, for a check of what the web port answers beside the door. */
  readonly base: string;
  /** A paired phone's token on the front door. */
  readonly phone: string;
  readonly pressed: string[][];
  readonly typed: string[];
  stop(): Promise<void>;
}

/**
 * The real front door with the door's handler and no socket yet; `lead` adds a crew router, so `?host=` names a
 * member. `tricks` hands the server a tricks surface (absent: none), and `crewLead` the lead that resolves and
 * dials a member.
 */
export async function frontDoor(lead: boolean, tricks?: TricksSurface, crewLead?: CrewLead) {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-door-review-"));
  const pressed: string[][] = [];
  const typed: string[] = [];
  const parts = (): SessionParts => ({
    herdr: plainPart<SessionParts["herdr"]>({
      mux: "herdr",
      capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
      listSessions: () => Promise.resolve(muxOk([])),
      typeText: (_pane: string, text: string) => {
        typed.push(text);
        return Promise.resolve(muxOk(undefined));
      },
      writeKeys: (_pane: string, keys: readonly string[]) => {
        pressed.push([...keys]);
        return Promise.resolve(muxOk(undefined));
      },
    }),
    engine: plainPart<SessionParts["engine"]>({
      // SAFETY: the routes read paneId, status, kind and the space fields of a pane; the rest stay unset.
      current: () => ({ agents: [DIALOG_PANE as AgentView], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      noteAttention: () => undefined,
      noteInput: () => undefined,
      stop: () => undefined,
    }),
    poker: plainPart<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: plainPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
  });
  const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
  let handler: DoorHandler | null = null;
  const audit = new AuditLog(() => undefined);
  const updateMonitor: Pick<UpdateMonitor, "status"> = {
    status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
  };
  const pairing = new PairingStore(filePairingIo(stateDir));
  const phone = (await pairing.enrolApproved("phone")).token;
  const server = startServer({
    cfg,
    door: { instance: "lab", ready: (h) => (handler = h) },
    registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
    push: new Push(cfg),
    snooze: new Snooze(cfg),
    notifyPrefs: new NotifyPrefsStore(cfg),
    // SAFETY: the snapshot route reads `status()` only; no other route of the monitor is asked here.
    updateMonitor: updateMonitor as UpdateMonitor,
    version: "1.0.0",
    audit,
    activity: new ActivityLedger(cfg),
    crew: { mode: lead ? "lead" : "solo", peerServesBrowser: false, conflict: null, trickReads: false },
    pairing,
    tricks,
    // A lead's crew router; the door's `?host=` rule needs only that one exists. It answers nothing here.
    crewLead,
    crewRouter: lead ? () => () => Promise.resolve(null) : undefined,
  });
  /** One request as the socket hands it over: marked with its caller, on the door's own handler. */
  const ask = (path: string, init: RequestInit = {}): Promise<Response> => {
    if (handler === null) throw new Error("the front door gave no door handler");
    const answer = handler;
    const caller: DoorCaller = { label: "test", pid: process.pid, uid: process.getuid?.() ?? 0, startTime: 1, exe: null, argv0: null };
    const request = new Request(`http://${DOOR_HOST}${path}`, { ...init, headers: { ...init.headers, host: DOOR_HOST } });
    markDoor(request, caller);
    return runAsDoor(caller, () => answer(request));
  };
  const stop = () => {
    void server.stop(true);
    rmSync(stateDir, { recursive: true, force: true });
  };
  return { stateDir, server, phone, pressed, typed, handler: () => handler, ask, stop };
}

/** {@link frontDoor} with the door open on its socket. */
export async function rig(lead: boolean, tricks?: TricksSurface): Promise<Rig> {
  const front = await frontDoor(lead, tricks);
  const { stateDir, server, phone, pressed, typed } = front;
  const sock = doorSocketPath(stateDir);
  const door = new DoorSocket({
    socketPath: sock,
    platform: HOST.platform,
    loadReader: () => loadPeerReader(),
    handler: front.handler,
    place: () => Promise.resolve({ kind: "outside" }),
    startTimeOf: () => Promise.resolve(1),
    audit: () => undefined,
    log: () => undefined,
  });
  if (!(await door.start())) throw new Error("the door did not open");
  return {
    sock,
    base: `http://127.0.0.1:${String(server.port)}`,
    phone,
    pressed,
    typed,
    stop: async () => {
      await door.stop();
      front.stop();
    },
  };
}

/** One request on the door's socket. */
export function onDoor(sock: string, path: string, init: RequestInit = {}): Promise<Response> {
  // SAFETY: `unix` is Bun's own fetch option, missing from the DOM type of RequestInit; Bun reads it.
  return fetch(`http://door${path}`, { ...init, unix: sock } as RequestInit);
}
export const keys = (sock: string, path: string, body: JsonValue): Promise<Response> =>
  onDoor(sock, path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
export const codeOf = async (res: Response): Promise<string | undefined> => asJsonString(parseJsonObject(await res.text())?.code);

