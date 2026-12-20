// A hold answers only the request its dialog shows (collie-dbb). Two permissions held at once on one
// pane must never trade decisions: a hold keeps the dialog on the screen only while that dialog still
// shows its own request, a request with a body is adopted only when the body shows, and the ask and the
// hold note of one read always name the same request. A single held permission in ordinary use keeps
// its card: a wrapped command, a cut command, a masked command and an Edit preview that scrolls.
// Scripted screens from the fixture corpus, as in hook-ask.test.ts.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import type { Answer, AskReply } from "../../web/src/lib/surface/ask.ts";
import { HOLD_WIRE_VERSION, holdAskOfNote, shownInput, type HoldDecision, type HoldRequest } from "../../web/src/lib/surface/hold.ts";
import { liftDialog, readerBlocks } from "../../web/src/lib/surface/lift.ts";
import { stripSgr } from "../../web/src/lib/surface/plain.ts";
import { loadProfiles, profileFor, resetProfileLog } from "../../web/src/lib/surface/profile.ts";
import type { Ask } from "../../web/src/lib/surface/surface.ts";
import { AskAnswerer, AskBook, hashAsksAsThePhoneReads } from "./ask.ts";
import { HoldBook, type HoldConn } from "./hold.ts";
import { takeHold } from "./hold.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "panes");
const fx = (name: string): string => stripSgr(readFileSync(join(FIXTURES, name), "utf8"));

const HARNESS = "claude";
const PANE = "%1";
const GEN = "claude:session-1";
const HOLD = loadProfiles().get(HARNESS)!.hold!;
const CWD = "/tmp/claude-lab/project";

const IDLE = fx("claude--v2301-idle.txt");
const BASH = fx("claude--permission-bash.txt");
const QUESTION = fx("claude--v2283-ask-two-line-question.txt");
/** A general-purpose subagent's `touch .../sub-one.txt`, drawn on the main screen. */
const SUB_ONE = fx("claude-lab--permission-bash-subagent--w82.txt");
/** The same dialog for another subagent's `touch .../sub-two.txt`: only the command differs. */
const SUB_TWO = SUB_ONE.replaceAll("sub-one", "sub-two");
/** A main-session Bash dialog 40 columns wide: the command wraps over two rows. */
const WRAPPED = fx("claude-lab--permission-bash--w40.txt");
/** A main-session Edit of docs/notes.txt whose preview adds ", edited". */
const EDIT = fx("claude-lab--permission-edit--w82.txt");
/** The same preview drawn for a general-purpose subagent. */
const EDIT_SUB = EDIT.replace(/^ Edit file\s*$/mu, " Edit file \u00b7 from the general-purpose agent");
/** A main-session Write of docs/lab-notes.md with its five lines. */
const WRITE = fx("claude-lab--permission-write--w82.txt");
const WRITE_BODY = "# Lab Notes\n\nThis is a throwaway project used for screen captures.\nIt has no real application code, only sample files.\nChanges here are safe to discard at any time.\n";

/** The screen once the hook decided: the dialog is gone and the hook's line shows. */
const decided = (call: string): string => `\u23fa ${call}\n  \u23bf  Allowed by PermissionRequest hook\n${IDLE}`;

const subRequest = (agent: string, file: string): Partial<HoldRequest> => ({ agent, agentType: "general-purpose", input: `touch ${CWD}/${file}`, cwd: CWD });
const editInput = (newString: string): string =>
  shownInput({ file_path: `${CWD}/docs/notes.txt`, old_string: "lab notes scratch", new_string: newString }, HOLD.inputShown, HOLD.inputDetails.Edit);

class ScriptPane {
  screen: string;
  keysSeen: string[] = [];
  beforeRead: ((pane: ScriptPane) => void) | null = null;
  constructor(screen: string) {
    this.screen = screen;
  }
  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.beforeRead?.(this);
    return Promise.resolve(muxOk({ paneId, text: this.screen, truncated: false, revision: 0 }));
  };
  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    this.keysSeen.push(...keys);
    return Promise.resolve(muxAck());
  };
}

class FakeConn implements HoldConn {
  replies: HoldDecision[] = [];
  released = 0;
  gone = false;
  reply(decision: HoldDecision): boolean {
    if (this.gone) return false;
    this.replies.push(decision);
    this.gone = true;
    return true;
  }
  release(): void {
    this.released += 1;
    this.gone = true;
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-hold-request-"));
  resetProfileLog();
});
afterEach(() => {
  hashAsksAsThePhoneReads(false);
  rmSync(dir, { recursive: true, force: true });
});

function rig(screen: string) {
  const pane = new ScriptPane(screen);
  const clock = { now: 2_000_000 };
  const now = (): number => clock.now;
  const holds = new HoldBook({ now, salt: "hold-salt", log: () => undefined, schedule: () => () => undefined });
  const book = new AskBook(now, "test-salt");
  book.attachHolds(holds);
  const answerer = new AskAnswerer({
    log: () => undefined,
    mux: pane,
    gate: new KeyGate(pane, now),
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    book,
    ring: new RowRing(),
    profile: (harness) => Promise.resolve(profileFor(harness, "2.1.301", { log: () => undefined })),
    generation: () => GEN,
    now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const poll = (): Ask | null => book.publish(PANE, GEN, liftDialog(readerBlocks(splitLines(parseAnsi(pane.screen)), HARNESS)));
  const answer = (ask: Ask, optionId: string, over: Partial<Answer> = {}): Promise<AskReply> =>
    answerer.handle({ askId: ask.id, hash: ask.hash, optionId, origin: "person_tap", ...over }, { session: "main", paneId: PANE, harness: HARNESS });
  const open = (over: Partial<HoldRequest> = {}): FakeConn => {
    const conn = new FakeConn();
    const request: HoldRequest = {
      v: HOLD_WIRE_VERSION,
      harness: HARNESS,
      pid: 4242,
      pidStartTime: 1234,
      markers: [{ namespace: "herdr", scope: "/run/herdr.sock", pane: "w1:p1" }],
      tool: "Bash",
      input: "mkfifo fixture-fifo",
      agent: null,
      hold: true,
      at: 1,
      ...over,
    };
    takeHold({ book: holds, generation: () => GEN, profile: (harness) => loadProfiles().get(harness)?.hold, reread: () => undefined }, PANE, request, conn, () => undefined);
    return conn;
  };
  /** One poll, and the snapshot's pairing rule: a hook ask comes with its own note, adopted; a keys ask with no adopted note. */
  const pollPaired = (): Ask | null => {
    const ask = poll();
    const note = holds.note(PANE);
    if (ask?.channel === "hook") {
      expect(note?.askId).toBe(ask.id);
      expect(note?.adopted).toBe(true);
    } else if (note?.state === "held") {
      expect(note.adopted).toBe(false);
    }
    return ask;
  };
  return { pane, holds, poll, pollPaired, answer, open };
}

describe("S1: a hold keeps a dialog only while it still shows the request", () => {
  test("two subagents hold sub-one and sub-two: the screen moves to sub-two, a Yes on sub-one's card writes no decision", async () => {
    const r = rig(SUB_ONE);
    const one = r.open({ ...subRequest("agent-1", "sub-one.txt"), at: 1 });
    const two = r.open({ ...subRequest("agent-2", "sub-two.txt"), at: 2 });
    const first = r.pollPaired()!;
    expect(first.channel).toBe("hook");
    expect(r.holds.note(PANE)?.input).toBe(`touch ${CWD}/sub-one.txt`);
    // The screen moves on to the second request: its card is the second hold's, never the first's.
    r.pane.screen = SUB_TWO;
    const second = r.pollPaired()!;
    expect(second.channel).toBe("hook");
    expect(second.id).not.toBe(first.id);
    expect(r.holds.note(PANE)?.input).toBe(`touch ${CWD}/sub-two.txt`);
    // A Yes on the old card of sub-one, with sub-two on the screen, decides nothing.
    const stale = await r.answer(first, "1");
    expect(stale.receipt?.outcome).toBe("refused");
    expect(one.replies).toEqual([]);
    expect(two.replies).toEqual([]);
    // The card on the screen answers the request it shows.
    r.pane.beforeRead = (pane) => {
      if (two.replies.length > 0) pane.screen = decided("Bash(touch sub-two.txt)");
    };
    const reply = await r.answer(second, "1");
    expect(reply.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(two.replies).toEqual(["allow"]);
    expect(one.replies).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("a hold whose dialog changed to another command between the poll and the tap decides nothing", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subRequest("agent-1", "sub-one.txt"));
    const ask = r.pollPaired()!;
    expect(ask.channel).toBe("hook");
    // No poll in between: the check read before the decision is what sees the other command.
    r.pane.screen = SUB_TWO;
    const reply = await r.answer(ask, "1");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(one.replies).toEqual([]);
  });
});

describe("S2: a request with a body is adopted only when the body shows", () => {
  test("a preview of another body of the same file is not adopted: its hold card answers, and the note never hides it", async () => {
    const r = rig(EDIT);
    const conn = r.open({ tool: "Edit", input: editInput("lab notes scratch, bravo"), cwd: CWD });
    const ask = r.pollPaired()!;
    // The screen's preview is the screen's own: a keys ask, never the hold's.
    expect(ask.channel).toBe("keys");
    const note = r.holds.note(PANE)!;
    expect(note).toMatchObject({ state: "held", adopted: false, tool: "Edit" });
    // A screen card's Yes under the hold's id decides nothing.
    const fromScreen = await r.answer(holdAskOfNote(note), "1");
    expect(fromScreen.receipt?.outcome).toBe("refused");
    expect(conn.replies).toEqual([]);
    // The hold card answers it.
    const fromCard = await r.answer(holdAskOfNote(note), "1", { via: "hold-card" });
    expect(fromCard.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("two subagents' previews of one file: the hold whose body shows adopts, the other waits on its hold card", async () => {
    const r = rig(EDIT_SUB);
    const bravo = r.open({ tool: "Edit", input: editInput("lab notes scratch, bravo"), cwd: CWD, agent: "agent-1", agentType: "general-purpose", at: 1 });
    const edited = r.open({ tool: "Edit", input: editInput("lab notes scratch, edited"), cwd: CWD, agent: "agent-2", agentType: "general-purpose", at: 2 });
    const ask = r.pollPaired()!;
    expect(ask.channel).toBe("hook");
    expect(r.holds.holdsOn(PANE).map((held) => [held.request.agent, held.dialog !== null])).toEqual([
      ["agent-1", false],
      ["agent-2", true],
    ]);
    r.pane.beforeRead = (pane) => {
      if (edited.replies.length > 0) pane.screen = decided("Update(docs/notes.txt)");
    };
    const reply = await r.answer(ask, "1");
    expect(reply.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(edited.replies).toEqual(["allow"]);
    expect(bravo.replies).toEqual([]);
  });

  test("two main-session previews of one file, the screen shows one: only that body's hold adopts", () => {
    const r = rig(EDIT);
    r.open({ tool: "Edit", input: editInput("lab notes scratch, bravo"), cwd: CWD, agent: null, at: 1 });
    // Same key (main session): the second replaces the first, so a fresh book per case.
    const s = rig(EDIT);
    s.open({ tool: "Edit", input: editInput("lab notes scratch, edited"), cwd: CWD, at: 1 });
    expect(r.pollPaired()!.channel).toBe("keys");
    expect(s.pollPaired()!.channel).toBe("hook");
  });

  test("a Write whose whole body shows adopts; one with another body does not", () => {
    const write = (body: string) => shownInput({ file_path: `${CWD}/docs/lab-notes.md`, content: body }, HOLD.inputShown, HOLD.inputDetails.Write);
    const r = rig(WRITE);
    r.open({ tool: "Write", input: write(WRITE_BODY), cwd: CWD });
    expect(r.pollPaired()!.channel).toBe("hook");
    const s = rig(WRITE);
    s.open({ tool: "Write", input: write(WRITE_BODY.replace("throwaway", "sample")), cwd: CWD });
    expect(s.pollPaired()!.channel).toBe("keys");
  });
});

describe("S3: the ask and the hold note of one read name the same request", () => {
  test("from an adopted subagent Bash to an adopted main Write: the first read after the switch pairs the Write's ask with the Write's note", () => {
    const r = rig(SUB_ONE);
    r.open({ ...subRequest("agent-1", "sub-one.txt"), at: 1 });
    r.open({ tool: "Write", input: shownInput({ file_path: `${CWD}/docs/lab-notes.md`, content: WRITE_BODY }, HOLD.inputShown, HOLD.inputDetails.Write), cwd: CWD, at: 2 });
    expect(r.pollPaired()!.channel).toBe("hook");
    r.pane.screen = WRITE;
    const ask = r.pollPaired()!;
    expect(ask.channel).toBe("hook");
    expect(r.holds.note(PANE)?.tool).toBe("Write");
  });

  test("an adopted hold whose dialog gave way to a question: the question is a keys ask and the note is not adopted", () => {
    const r = rig(SUB_ONE);
    r.open(subRequest("agent-1", "sub-one.txt"));
    expect(r.pollPaired()!.channel).toBe("hook");
    r.pane.screen = QUESTION;
    expect(r.pollPaired()!.channel).toBe("keys");
  });
});

describe("a single held permission keeps its card in ordinary use", () => {
  async function keeps(screen: string, over: Partial<HoldRequest>, after: string, reads = 3): Promise<void> {
    const r = rig(screen);
    const conn = r.open(over);
    const ask = r.pollPaired()!;
    expect(ask.channel).toBe("hook");
    for (let i = 0; i < reads; i += 1) expect(r.pollPaired()?.id).toBe(ask.id);
    r.pane.beforeRead = (pane) => {
      if (conn.replies.length > 0) pane.screen = after;
    };
    const reply = await r.answer(ask, "1");
    expect(reply.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
    expect(r.pane.keysSeen).toEqual([]);
  }

  test("a Bash command that wraps over two rows", async () => {
    await keeps(WRAPPED, { input: `touch ${CWD}/scratch-one.txt` }, decided("Bash(touch scratch-one.txt)"));
  });

  test("a masked command, with the bridge hashing the rows the phone reads", async () => {
    hashAsksAsThePhoneReads(true);
    const command = "PGPASSWORD=exampleA psql -h db.sample.test";
    await keeps(BASH.replaceAll("mkfifo fixture-fifo", command), { input: command }, decided("Bash(PGPASSWORD=exampleA psql)"));
  });

  test("an Edit preview that scrolls: rows printed above move the dialog, the hold keeps it", async () => {
    const r = rig(EDIT);
    const conn = r.open({ tool: "Edit", input: editInput("lab notes scratch, edited"), cwd: CWD });
    const ask = r.pollPaired()!;
    expect(ask.channel).toBe("hook");
    // The pane scrolls: rows above the dialog go, others come; the dialog itself is unchanged.
    const rows = EDIT.split("\n");
    r.pane.screen = ["  \u23bf  Read 1 file", "", ...rows.slice(4)].join("\n");
    expect(r.pollPaired()?.id).toBe(ask.id);
    r.pane.screen = [...rows.slice(0, 2), "", "", ...rows.slice(2)].join("\n");
    expect(r.pollPaired()?.id).toBe(ask.id);
    r.pane.beforeRead = (pane) => {
      if (conn.replies.length > 0) pane.screen = decided("Update(docs/notes.txt)");
    };
    const reply = await r.answer(ask, "1");
    expect(reply.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
  });

  test("a long command the dialog cuts: never adopted, its hold card answers it", async () => {
    const long = `${"echo sample-chunk-of-a-long-command && ".repeat(6)}true`;
    const cutRow = `   ${long.slice(0, 120)}\u2026`;
    const screen = BASH.split("\n").map((row) => (/^\s{3}mkfifo fixture-fifo\s*$/u.test(row) ? cutRow : row)).join("\n");
    expect(screen).toContain(cutRow);
    const r = rig(screen);
    const conn = r.open({ input: long });
    expect(r.pollPaired()!.channel).toBe("keys");
    for (let i = 0; i < 3; i += 1) r.pollPaired();
    const note = r.holds.note(PANE)!;
    expect(note).toMatchObject({ state: "held", adopted: false });
    const reply = await r.answer(holdAskOfNote(note), "1", { via: "hold-card" });
    expect(reply.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
  });
});
