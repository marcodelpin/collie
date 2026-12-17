// The notice card's key on the real front door (codex collie-a99gc-r2, P1 above-prompt-notice.ts:49):
// `startServer` on an ephemeral loopback port, a scripted multiplexer, and the session's own Surface shadow.
// notice-card-binding.test.ts holds the check itself; this file holds that `/api/pane/:id/keys` hands it
// the session's shadow, so a dialog event refuses the card's key there too.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { claudeBuildBlocks } from "../web/src/lib/harness/claude/index.ts";
import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { ClientTokenStore, fileClientTokensIo } from "./client-tokens.ts";
import { loadConfig } from "./config.ts";
import { EventBus } from "./events/bus.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxAck, muxOk } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import { SurfaceShadow } from "./surface/shadow.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";

const PANE = "w1:p1";
const OFFER = readFileSync(join(import.meta.dir, "..", "web", "src", "fixtures", "panes", "claude--v2340-heads-up-no-glyph--w234.txt"), "utf8");

/** A part with exactly the named methods. */
function plainPart<T>(impl: Partial<T>): T {
  // SAFETY: the keys route asks the adapter for `mux`, `capabilities`, `readGrid` and `writeKeys`, and the
  // engine for `current`, `noteAttention`, `noteInput` and `pokeNow`; the rest only for `stop` and `clearAll`.
  return impl as T;
}

describe("the notice card's key on the real keys route", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-notice-door-"));
  const sent: string[][] = [];
  const readGrid = (paneId: string) => Promise.resolve(muxOk({ paneId, text: OFFER, truncated: false, revision: 1 }));
  const agent: AgentView = { paneId: PANE, workspaceId: "w1", workspaceLabel: "one", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", status: "idle", cwd: stateDir, focused: false };
  const shadow = new SurfaceShadow({ mux: { readGrid }, pollMs: 1_000, log: () => undefined, version: async () => "2.1.340", schedule: () => () => undefined });
  let base = "";
  let token = "";
  let stop: () => void = () => undefined;

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    token = (await pairing.enrolApproved("phone")).token;
    const parts = (): SessionParts => ({
      herdr: plainPart<SessionParts["herdr"]>({
        mux: "herdr",
        capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
        listSessions: () => Promise.resolve(muxOk([])),
        readGrid,
        writeKeys: (_pane, keys) => {
          sent.push([...keys]);
          return Promise.resolve(muxAck());
        },
        refresh: () => Promise.resolve(),
      }),
      engine: plainPart<SessionParts["engine"]>({
        current: () => ({ agents: [agent], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
        noteAttention: () => undefined,
        noteInput: () => undefined,
        pokeNow: () => undefined,
        stop: () => undefined,
      }),
      poker: plainPart<SessionParts["poker"]>({ stop: () => undefined }),
      notifications: plainPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
      surface: shadow,
    });
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => {
        throw new Error("the keys route reads no update status");
      },
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the keys route reads nothing from the monitor.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog(() => undefined),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
      clients: new ClientTokenStore(fileClientTokensIo(stateDir)),
      events: new EventBus({ machine: () => "machine-1", bootId: "bootone" }),
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
    await shadow.observe([agent]);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("the card's key goes through until a dialog event comes, and is refused after it", async () => {
    const card = claudeBuildBlocks(splitLines(parseAnsi(OFFER))).flatMap((b) => (b.kind === "menu" ? [b.menu] : []))[0]!;
    const tap = () =>
      fetch(`${base}/api/pane/${encodeURIComponent(PANE)}/keys`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base, authorization: `Bearer ${token}` },
        body: JSON.stringify({ keys: ["1"], expected_prompt: card.signature, expected_styled: card.styledSignature }),
      });
    expect((await tap()).status).toBe(200);
    expect(sent).toEqual([["1"]]);
    expect(shadow.edge(PANE, "dialog", Date.now())).toBe(true);
    const refused = await tap();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "prompt_changed", reason: "dialog_open" });
    expect(sent).toEqual([["1"]]);
  });
});
