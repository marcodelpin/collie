import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLog } from "../audit.ts";
import { discoverClaudeCommands } from "../claude-commands.ts";
import { rankByUse, readSkillUsage } from "../claude-usage.ts";
import type { ClientRecord } from "../client-mark.ts";
import type { JsonValue } from "../json.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { CREW, peerStore, T0 } from "./fixtures.ts";
import {
  apiPathFor,
  budgetOf,
  CLIENT_ROUTE_PREFIX,
  crewRouteFor,
  encodeLeadClient,
  forwardAuditAction,
  forwardKind,
  forwardToPeer,
  LEAD_CLIENT_HEADER,
  MemberPaneReads,
  textAnswerOf,
  type ForwardDeps,
  type ForwardTransport,
} from "./forward.ts";
import { maskForwardedAnswer } from "./mask.ts";
import { PANE_READ_BUDGET_MS, type CrewLink, type PeerOutcome } from "./peer-client.ts";
import type { PeerState } from "./registry.ts";
import { createCrewRouter, CREW_PREFIX } from "./router.ts";
import { serializeTrustStore, TrustStore, type TrustStoreIo } from "./trust-store.ts";

// A pane's command list across the crew: `GET /api/pane/<id>/claude-commands?host=<member>` from the phone reaches
// the member that owns the pane, which reads its own skills and its own use counts. A GET and nothing else, never
// for a client token (#938), and masked again on the lead (CREW_PROTOCOL.md, sections 5 and 9.1).

const PATH = "/api/pane/w1%3Ap1/claude-commands";
const ROUTE = "pane/w1%3Ap1/claude-commands";
const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const STATE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.33.3", conflict: null, preflight: null };
const OWNER: ClientRecord = { kind: "owner", name: "desk-tui", id: "abcdefgh" };
const AUTHED = { authorization: `Bearer ${CREW.secret}`, "x-crew-protocol": "2" };
const KEY = `sk-test-placeholder-${"0".repeat(40)}`;

/** The rows of an answer the lead passed on. */
function asRows(text: string): { command: string; description: string }[] {
  // SAFETY: the test reads what the lead's own serialiser wrote, and asserts each value it uses.
  return (JSON.parse(text) as { commands: { command: string; description: string }[] }).commands;
}

const ok = (value: Response): PeerOutcome<Response> => ({ ok: true, value, status: value.status, member: "laptop", receivedAt: 1, date: null });

/** A dial that answers what `answer` says, and records what was dialled. */
function dialOf(answer: (route: string, init: RequestInit) => Promise<PeerOutcome<Response>>) {
  const calls: { route: string; method: string | undefined; budgetMs: number | undefined }[] = [];
  const transport: ForwardTransport = async (_link, route, _params, init, budgetMs) => {
    calls.push({ route, method: init.method, budgetMs });
    return answer(route, init);
  };
  return { transport, calls };
}

function viaLead(transport: ForwardTransport, deps: Partial<ForwardDeps> = {}, method = "GET"): Promise<Response> {
  const url = new URL(`https://lead.example${PATH}?host=laptop`);
  return forwardToPeer(new Request(url, { method }), url, { link: LINK, state: STATE, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, mask: maskForwardedAnswer, transport, ...deps });
}

/** The real router of a member, with `dispatch` as its own routes. */
function memberRouter(dispatch: (path: string) => Promise<Response>) {
  let contents: string | null = serializeTrustStore(peerStore());
  const io: TrustStoreIo = { read: async () => contents, write: async (_p, d) => void (contents = d) };
  const handler = createCrewRouter({
    store: new TrustStore("/unused", io),
    audit: new AuditLog(() => undefined, { now: () => T0 }),
    transportPinned: true,
    now: () => T0,
    dispatch: (_req, url) => dispatch(url.pathname),
  });
  return async (route: string, init: RequestInit): Promise<Response> => {
    const url = new URL(`https://peer.example${CREW_PREFIX}${route}`);
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(AUTHED)) headers.set(name, value);
    return (await handler(new Request(url, { method: init.method ?? "GET", headers }), url)) ?? new Response("not found", { status: 404 });
  };
}

describe("a pane's command list across the crew", () => {
  test("a GET crosses on both sides, as a read of the member's disk; no other method does", () => {
    expect(crewRouteFor(PATH, "GET")).toBe(ROUTE);
    expect(apiPathFor(ROUTE, "GET")).toBe(PATH);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", undefined]) {
      expect({ method, lead: crewRouteFor(PATH, method), member: apiPathFor(ROUTE, method) }).toEqual({ method, lead: null, member: null });
    }
    for (const path of [`${PATH}/x`, `${PATH}/`, "/api/claude-commands", "/api/workspace/w1/claude-commands"]) expect(crewRouteFor(path, "GET")).toBeNull();
    expect(forwardKind(ROUTE, "GET")).toBe("read");
    expect(forwardAuditAction(ROUTE, "GET")).toBeNull();
    expect(textAnswerOf(ROUTE)).toBe("commands");
    expect(budgetOf("read", ROUTE)).toBe(PANE_READ_BUDGET_MS);
  });

  test("a member's pane gives the member's own rows, ranked by the member's own counts", async () => {
    const home = mkdtempSync(join(tmpdir(), "collie-member-commands-"));
    try {
      const configDir = join(home, ".claude");
      mkdirSync(join(configDir, "commands"), { recursive: true });
      writeFileSync(join(configDir, "commands", "alpha.md"), "---\ndescription: First example\n---\nx\n");
      writeFileSync(join(configDir, "commands", "beta.md"), "---\ndescription: Second example\nargument-hint: <name>\n---\nx\n");
      writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ skillUsage: { beta: { usageCount: 4, lastUsedAt: 1 } } }));
      const paths: string[] = [];
      const member = memberRouter(async (path) => {
        paths.push(path);
        const rows = await discoverClaudeCommands({ home, cwd: null, configDir });
        return Response.json({ commands: rankByUse(rows, await readSkillUsage({ home, configDir })) });
      });
      const dial = dialOf(async (route, init) => ok(await member(route, init)));
      const res = await viaLead(dial.transport, { device: "phone" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        commands: [
          { command: "/alpha", description: "First example", argHint: "" },
          { command: "/beta", description: "Second example", argHint: "<name>", usedRank: 1 },
        ],
      });
      expect(paths).toEqual([PATH]);
      expect(dial.calls).toEqual([{ route: ROUTE, method: "GET", budgetMs: PANE_READ_BUDGET_MS }]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a POST is refused by the lead before any dial, and by the member's router before any route", async () => {
    const dial = dialOf(async () => ok(Response.json({})));
    const res = await viaLead(dial.transport, {}, "POST");
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchObject({ ok: false, code: "route_not_federated" });
    expect(dial.calls).toEqual([]);

    const paths: string[] = [];
    const member = memberRouter(async (path) => {
      paths.push(path);
      return Response.json({});
    });
    expect((await member(ROUTE, { method: "POST" })).status).toBe(404);
    const label = { [LEAD_CLIENT_HEADER]: encodeLeadClient(OWNER) };
    expect((await member(`${CLIENT_ROUTE_PREFIX}${ROUTE}`, { method: "POST", headers: label })).status).toBe(404);
    expect(paths).toEqual([]);
  });

  test("a client token gets the lead's 501, an owner's token too, and the member is not dialled", async () => {
    for (const client of [OWNER, { name: "watcher", id: "zzzz2222" }]) {
      const dial = dialOf(async () => ok(Response.json({ commands: [] })));
      const res = await viaLead(dial.transport, { client, clientForward: true, device: `token:${client.name}` });
      expect(res.status).toBe(501);
      expect(await res.json()).toMatchObject({ ok: false, code: "route_not_federated" });
      expect(dial.calls).toEqual([]);
    }
  });

  test("an older member's 404 comes back as a 404 and leaves no line that says the pane cannot be read", async () => {
    const lines: string[] = [];
    const dial = dialOf(async () => ok(Response.json({ error: "not found" }, { status: 404 })));
    const res = await viaLead(dial.transport, { paneReads: new MemberPaneReads((line) => lines.push(line)) });
    expect(res.status).toBe(404);
    expect(dial.calls).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  test("a member that does not answer is a 503 that names it, never the lead's own rows", async () => {
    const dial = dialOf(async () => ({ ok: false, state: "unreachable", reason: "timeout", attempted: true, receivedAt: 1 }));
    const res = await viaLead(dial.transport);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, code: "host_unreachable", host: "laptop" });
  });

  test("the lead masks a key in a description or a hint, leaves the rest as sent, and refuses a body it cannot read", async () => {
    const plain = { commands: [{ command: "/alpha", description: "First example", argHint: "<name>", usedRank: 1 }] };
    const same = await viaLead(dialOf(async () => ok(Response.json(plain))).transport);
    expect(await same.text()).toBe(JSON.stringify(plain));

    const leaky = { commands: [{ command: "/alpha", description: `Uses ${KEY}`, argHint: KEY, usedRank: 1 }] };
    const text = await (await viaLead(dialOf(async () => ok(Response.json(leaky))).transport)).text();
    expect(text).not.toContain(KEY);
    expect(text).toContain("\u2022");
    expect(text).toContain(`"command":"/alpha"`);
    expect(text).toContain(`"usedRank":1`);

    for (const bad of ["[]", "{}", `{"commands":[1]}`, `{"commands":[{"command":"/a","description":{"x":1}}]}`, "<html>"]) {
      const res = await viaLead(dialOf(async () => ok(new Response(bad, { status: 200 }))).transport);
      expect({ bad, status: res.status }).toEqual({ bad, status: 502 });
      expect(await res.json()).toMatchObject({ code: "answer_unmaskable" });
    }
  });

  test("the lead masks before it cuts, holds a member to 1000 rows of 200 characters, and passes the four known fields alone", async () => {
    const answered = async (body: JsonValue) => (await viaLead(dialOf(async () => ok(Response.json(body))).transport)).text();
    // The key starts before the cut and ends after it: cut first, its head would stay in clear.
    const crossing = `${"a ".repeat(89)}${KEY}`;
    const cut = await answered({ commands: [{ command: "/alpha", description: crossing, argHint: crossing }] });
    expect(cut).not.toContain("sk-test-placeholder");

    const many = Array.from({ length: 1200 }, (_, i) => ({ command: `/x${String(i)}`, description: "d ".repeat(1500), argHint: "" }));
    const rows = asRows(await answered({ commands: many }));
    expect(rows).toHaveLength(1000);
    expect(rows.every((row) => row.description.length === 200)).toBe(true);

    const extra = { command: "/alpha", description: "First", argHint: "", usedRank: KEY, note: KEY, more: { deep: [KEY] } };
    expect(await answered({ commands: [extra, { command: `/${"x".repeat(5000)}`, description: "", argHint: "" }], note: KEY })).toBe(
      JSON.stringify({ commands: [{ command: "/alpha", description: "First", argHint: "" }] }),
    );
    const res = await viaLead(dialOf(async () => ok(Response.json({ commands: [{ command: { key: KEY }, description: "" }] }))).transport);
    expect(res.status).toBe(502);
  });
});
