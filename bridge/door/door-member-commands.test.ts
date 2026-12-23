import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { CrewLead } from "../crew/lead.ts";
import { forwardToPeer } from "../crew/forward.ts";
import type { CrewLink } from "../crew/peer-client.ts";
import type { PeerState } from "../crew/registry.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { codeOf, frontDoor, plainPart } from "./door.rig.ts";
import { markDoor, runAsDoor, type DoorCaller } from "./mark.ts";
import { DOOR_HOST } from "./routes.ts";

// The command list of a member's pane, read by a program on the lead's local door: reads may name a member
// (docs/local-door.md), so it crosses as the phone's does, masked and cut by the lead. A write never does. Asked on the door's own handler,
// behind the socket: what the socket itself does is tested in listener.test.ts and door-server.test.ts.

const PATH = "/api/pane/w1%3Ap1/claude-commands";
const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const STATE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.33.3", conflict: null, preflight: null };
const KEY = `sk-test-placeholder-${"0".repeat(40)}`;

/** One request as the socket hands it over: marked with its caller, on the door's own handler. */
function ask(front: Awaited<ReturnType<typeof frontDoor>>, path: string, init: RequestInit = {}): Promise<Response> {
  const answer = front.handler();
  if (answer === null) throw new Error("the front door gave no door handler");
  const caller: DoorCaller = { label: "test", pid: process.pid, uid: process.getuid?.() ?? 0, startTime: 1, exe: null, argv0: null };
  const request = new Request(`http://${DOOR_HOST}${path}`, { ...init, headers: { ...init.headers, host: DOOR_HOST } });
  markDoor(request, caller);
  return runAsDoor(caller, () => answer(request));
}

describe("a member's command list on the local door", () => {
  let lead: Awaited<ReturnType<typeof frontDoor>>;
  const dialled: string[] = [];
  const row = { command: "/alpha", description: `Uses ${KEY}`, argHint: "", usedRank: 1, extra: KEY };

  beforeAll(async () => {
    const crewLead = plainPart<CrewLead>({
      contributions: () => [],
      resolve: () => ({ kind: "peer", link: LINK, state: STATE }),
      // The real forward, with a member that answers one row: the lead's own rules decide what crosses.
      forward: (req, url, resolved, handed) =>
        forwardToPeer(req, url, {
          ...handed,
          link: resolved.link,
          state: resolved.state,
          maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
          transport: async (_link, route, _params, init) => {
            dialled.push(`${init.method ?? "GET"} ${route}`);
            return { ok: true, value: Response.json({ commands: [row] }), status: 200, member: "laptop", receivedAt: 1, date: null };
          },
        }),
    });
    lead = await frontDoor(true, undefined, crewLead);
  });
  afterAll(() => lead.stop());

  test("a read with ?host= answers the member's rows, a key in them masked and an unknown field gone", async () => {
    const res = await ask(lead, `${PATH}?host=laptop`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain(KEY);
    expect(JSON.parse(body)).toEqual({ commands: [{ command: "/alpha", description: expect.stringMatching(/^Uses .*\u2022/), argHint: "", usedRank: 1 }] });
    expect(dialled).toEqual(["GET pane/w1%3Ap1/claude-commands"]);
  });

  test("the same door takes no write for that member, and dials nobody", async () => {
    dialled.length = 0;
    const res = await ask(lead, "/api/pane/w1%3Ap1/keys?host=laptop", { method: "POST", body: JSON.stringify({ id: "door-member-commands-1", keys: ["Enter"] }) });
    expect({ status: res.status, code: await codeOf(res) }).toEqual({ status: 409, code: "door.local_only" });
    expect((await ask(lead, `${PATH}?host=laptop`, { method: "POST" })).status).toBe(404);
    expect(dialled).toEqual([]);
  });
});
