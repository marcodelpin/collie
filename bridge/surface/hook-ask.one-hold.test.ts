// Two permissions held at once on one pane (collie-dbb). A hold is tied to the dialog on the screen
// only while it is the one undecided hold of its tool family on the pane. As soon as a second one
// waits, none is: the dialog on the screen is a keys ask bound to the rows the screen shows, and each
// request is answered from its own hold card, which shows the hook's exact input. When one is left
// and the screen shows its dialog, it is adopted again. The screen's text is never compared with a
// second request to tell the two apart: a dialog can hide whitespace, wrap, clip and leave out scope.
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
import { HoldBook, takeHold, type Held, type HoldConn } from "./hold.ts";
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
const MARK = " \u00b7 from the general-purpose agent";

const IDLE = fx("claude--v2301-idle.txt");
const BASH = fx("claude--permission-bash.txt");
/** A general-purpose subagent's `touch .../sub-one.txt`, drawn on the main screen. */
const SUB_ONE = fx("claude-lab--permission-bash-subagent--w82.txt");
/** The same dialog for another subagent's `touch .../sub-two.txt`: only the command differs. */
const SUB_TWO = SUB_ONE.replaceAll("sub-one", "sub-two");
/** A subagent's Bash dialog that prints `command` where sub-one's command stands. */
const subBash = (command: string): string => SUB_ONE.replaceAll(`touch ${CWD}/sub-one.txt`, command);
/** A main-session Bash dialog 40 columns wide: the command wraps over two rows. */
const WRAPPED = fx("claude-lab--permission-bash--w40.txt");
/** A main-session Edit of docs/notes.txt whose preview adds ", edited". */
const EDIT = fx("claude-lab--permission-edit--w82.txt");
/** The same preview drawn for a general-purpose subagent. */
const EDIT_SUB = EDIT.replace(/^ Edit file\s*$/mu, ` Edit file${MARK}`);
/** A main-session Write of docs/lab-notes.md with its five lines. */
const WRITE = fx("claude-lab--permission-write--w82.txt");
/** The same Write drawn for a general-purpose subagent. */
const WRITE_SUB = WRITE.replace(/^ Create file\s*$/mu, ` Create file${MARK}`);
const WRITE_BODY = "# Lab Notes\n\nThis is a throwaway project used for screen captures.\nIt has no real application code, only sample files.\nChanges here are safe to discard at any time.\n";

/** The screen once the hook decided: the dialog is gone and the hook's line shows. */
const decided = (call: string): string => `\u23fa ${call}\n  \u23bf  Allowed by PermissionRequest hook\n${IDLE}`;

const sub = (agent: string): Partial<HoldRequest> => ({ agent, agentType: "general-purpose", cwd: CWD });
const subTouch = (agent: string, file: string): Partial<HoldRequest> => ({ ...sub(agent), input: `touch ${CWD}/${file}` });
const editInput = (newString: string, replaceAll = false): string =>
  shownInput({ file_path: `${CWD}/docs/notes.txt`, old_string: "lab notes scratch", new_string: newString, replace_all: replaceAll }, HOLD.inputShown, HOLD.inputDetails.Edit);
const writeInput = (body: string): string => shownInput({ file_path: `${CWD}/docs/lab-notes.md`, content: body }, HOLD.inputShown, HOLD.inputDetails.Write);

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
  dir = mkdtempSync(join(tmpdir(), "collie-one-hold-"));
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
  let at = 0;
  const open = (over: Partial<HoldRequest> = {}): FakeConn => {
    const conn = new FakeConn();
    at += 1;
    clock.now += 1;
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
      at,
      ...over,
    };
    takeHold({ book: holds, generation: () => GEN, profile: (harness) => loadProfiles().get(harness)?.hold, reread: () => undefined }, PANE, request, conn, () => undefined);
    return conn;
  };
  /** The hold of one subagent. */
  const held = (agent: string | null): Held => holds.holdsOn(PANE).find((h) => h.request.agent === agent)!;
  /** The hold card of one hold: its live ask, tapped from the hold card. */
  const card = (agent: string | null, optionId = "1"): Promise<AskReply> => answer(held(agent).ask!, optionId, { via: "hold-card" });
  return { pane, holds, clock, poll, answer, open, held, card };
}

type R = ReturnType<typeof rig>;

/** No hold owns the screen: the card on the screen is a keys ask, and no note says adopted. */
function expectKeysOnly(r: R): Ask {
  const ask = r.poll()!;
  expect(ask.channel).toBe("keys");
  for (const held of r.holds.holdsOn(PANE)) expect(held.dialog).toBeNull();
  expect(r.holds.note(PANE)?.adopted).toBe(false);
  return ask;
}

describe("S1: with two undecided holds of one family on the pane, no hold owns the dialog", () => {
  test("two subagents' Bash requests, both waiting before the first read: the screen is a keys ask, each hold card answers its own request", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    expectKeysOnly(r);
    // The person sees one hold card at a time: the oldest waits first, with the hook's exact input.
    expect(r.holds.note(PANE)).toMatchObject({ state: "held", adopted: false, input: `touch ${CWD}/sub-one.txt` });
    const reply = await r.card("agent-2");
    expect(reply.receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(two.replies).toEqual(["allow"]);
    expect(one.replies).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("sub-one adopted first, then sub-two waits: the adoption ends, sub-one's old id decides nothing", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    expectKeysOnly(r);
    // The screen card that still carries sub-one's adopted id is refused, from the screen and from a card.
    expect((await r.answer(adopted, "1")).receipt?.outcome).toBe("refused");
    expect((await r.answer(adopted, "1", { via: "hold-card" })).receipt?.outcome).toBe("refused");
    expect(one.replies).toEqual([]);
    expect(two.replies).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("sub-one adopted, sub-two arrives and the screen moves to sub-two before any poll: Yes on sub-one's card decides nothing", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    r.pane.screen = SUB_TWO;
    const reply = await r.answer(adopted, "1");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(one.replies).toEqual([]);
    expect(two.replies).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("the last read before the decision: a second hold that arrives while the first one's tap runs ends the adoption", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const adopted = r.poll()!;
    let two: FakeConn | null = null;
    r.pane.beforeRead = () => {
      two ??= r.open(subTouch("agent-2", "sub-two.txt"));
    };
    const reply = await r.answer(adopted, "1");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(one.replies).toEqual([]);
    expect(two!.replies).toEqual([]);
    r.pane.beforeRead = null;
    // Nothing was decided, so sub-one is still waiting, on its hold card.
    expect(r.held("agent-1").state).toBe("held");
    expectKeysOnly(r);
  });

  test('whitespace the screen cannot show: `touch "a b.txt"` adopted, then `touch "ab.txt"` waits and the screen shows it; Yes on the first card decides nothing', async () => {
    const r = rig(subBash('touch "a b.txt"'));
    const a = r.open({ ...sub("agent-1"), input: 'touch "a b.txt"' });
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const b = r.open({ ...sub("agent-2"), input: 'touch "ab.txt"' });
    r.pane.screen = subBash('touch "ab.txt"');
    expect((await r.answer(adopted, "1")).receipt?.outcome).toBe("refused");
    expect(a.replies).toEqual([]);
    expect(b.replies).toEqual([]);
    expectKeysOnly(r);
  });

  test("one command line inside a longer command: `echo one` adopted, then `echo one; echo two` waits; Yes on the first card decides nothing", async () => {
    const r = rig(subBash("echo one"));
    const a = r.open({ ...sub("agent-1"), input: "echo one" });
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const b = r.open({ ...sub("agent-2"), input: "echo one\necho two" });
    expect((await r.answer(adopted, "1")).receipt?.outcome).toBe("refused");
    expect(a.replies).toEqual([]);
    expect(b.replies).toEqual([]);
  });

  test("an Edit adopted, then an Edit of the same file with another scope waits: the adoption ends", async () => {
    const r = rig(EDIT_SUB);
    const all = r.open({ tool: "Edit", ...sub("agent-1"), input: editInput("lab notes scratch, edited", true) });
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const some = r.open({ tool: "Edit", ...sub("agent-2"), input: editInput("lab notes scratch, edited") });
    expectKeysOnly(r);
    expect((await r.answer(adopted, "1")).receipt?.outcome).toBe("refused");
    expect(all.replies).toEqual([]);
    expect(some.replies).toEqual([]);
  });

  test("two Edits of one file, both waiting before the first read: keys only", () => {
    const r = rig(EDIT_SUB);
    r.open({ tool: "Edit", ...sub("agent-1"), input: editInput("lab notes scratch, bravo") });
    r.open({ tool: "Edit", ...sub("agent-2"), input: editInput("lab notes scratch, edited") });
    expectKeysOnly(r);
  });

  test("two Writes of one file, a short body and a longer one, both waiting: keys only, each hold card answers its own body", async () => {
    const r = rig(WRITE_SUB);
    const short = r.open({ tool: "Write", ...sub("agent-1"), input: writeInput("# Lab Notes\n") });
    const long = r.open({ tool: "Write", ...sub("agent-2"), input: writeInput(WRITE_BODY) });
    expectKeysOnly(r);
    expect((await r.card("agent-1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(short.replies).toEqual(["allow"]);
    expect(long.replies).toEqual([]);
  });

  test("a Write adopted, then a Write of another body waits: the adoption ends", async () => {
    const r = rig(WRITE_SUB);
    const first = r.open({ tool: "Write", ...sub("agent-1"), input: writeInput(WRITE_BODY) });
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const second = r.open({ tool: "Write", ...sub("agent-2"), input: writeInput("# Lab Notes\n") });
    expectKeysOnly(r);
    expect((await r.answer(adopted, "1")).receipt?.outcome).toBe("refused");
    expect(first.replies).toEqual([]);
    expect(second.replies).toEqual([]);
  });

  test("a Write and an Edit are one family: an Edit waiting ends a Write's adoption", () => {
    const r = rig(WRITE_SUB);
    r.open({ tool: "Write", ...sub("agent-1"), input: writeInput(WRITE_BODY) });
    expect(r.poll()!.channel).toBe("hook");
    r.open({ tool: "Edit", ...sub("agent-2"), input: editInput("lab notes scratch, edited") });
    expectKeysOnly(r);
  });

  test("when one is left and the screen shows its dialog, it is adopted again under a new id", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const first = r.poll()!;
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    expectKeysOnly(r);
    // Sub-two is answered from its hold card: sub-one is the one left.
    expect((await r.card("agent-2")).receipt).toMatchObject({ outcome: "sent" });
    expect(two.replies).toEqual(["allow"]);
    const again = r.poll()!;
    expect(again.channel).toBe("hook");
    expect(again.id).not.toBe(first.id);
    expect(r.held("agent-1").dialog).not.toBeNull();
    expect(r.holds.note(PANE)).toMatchObject({ askId: again.id, adopted: true, input: `touch ${CWD}/sub-one.txt` });
    r.pane.beforeRead = (pane) => {
      if (one.replies.length > 0) pane.screen = decided("Bash(touch sub-one.txt)");
    };
    expect((await r.answer(again, "1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(one.replies).toEqual(["allow"]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("another family waiting beside an adopted hold does not end the adoption", () => {
    const r = rig(SUB_ONE);
    r.open(subTouch("agent-1", "sub-one.txt"));
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    r.open({ tool: "Write", ...sub("agent-2"), input: writeInput(WRITE_BODY) });
    expect(r.poll()?.id).toBe(adopted.id);
    expect(r.held("agent-1").dialog).not.toBeNull();
  });
});

describe("S2: the ask and the hold note of one snapshot name the same request", () => {
  /**
   * The snapshot's pairing: the Surface carries the ask its shadow poll cached, and the note is asked
   * for that ask. A note that says adopted names the very ask the Surface carries, and a Surface that
   * carries a waiting hold's ask comes with that hold's note.
   */
  function snapshot(r: R, cached: Ask | null) {
    const note = r.holds.note(PANE, cached?.id ?? null);
    if (note?.state === "held" && note.adopted) expect(note.askId).toBe(cached?.id ?? "no ask");
    const owner = cached === null ? undefined : r.holds.holdsOn(PANE).find((held) => held.state === "held" && held.ask?.id === cached.id);
    if (owner !== undefined) expect(note?.askId).toBe(cached!.id);
    return note;
  }

  test("the shadow cached one hold's ask, then a prepare read adopted another family's dialog: the note stays with the cached ask", () => {
    const r = rig(SUB_ONE);
    r.open({ tool: "Write", ...sub("agent-2"), input: writeInput(WRITE_BODY) });
    r.open(subTouch("agent-1", "sub-one.txt"));
    const cached = r.poll()!;
    expect(cached.channel).toBe("hook");
    // A prepare read between two shadow polls: the screen now shows the Write, which its hold adopts.
    r.pane.screen = WRITE_SUB;
    expect(r.poll()?.channel).toBe("hook");
    expect(snapshot(r, cached)).toMatchObject({ askId: cached.id, adopted: true, tool: "Bash" });
  });

  test("the shadow cached a keys ask before the hook connected, then a prepare read adopted: the note is not adopted, so its hold card shows", async () => {
    const r = rig(SUB_ONE);
    const cached = r.poll()!;
    expect(cached.channel).toBe("keys");
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    expect(r.poll()?.channel).toBe("hook");
    const note = snapshot(r, cached)!;
    expect(note).toMatchObject({ state: "held", adopted: false, input: `touch ${CWD}/sub-one.txt` });
    // The cached screen card was voided when the hold opened: its tap sends nothing.
    expect((await r.answer(cached, "1")).receipt?.outcome).toBe("refused");
    expect(r.pane.keysSeen).toEqual([]);
    r.pane.beforeRead = (pane) => {
      if (one.replies.length > 0) pane.screen = decided("Bash(touch sub-one.txt)");
    };
    expect((await r.answer(holdAskOfNote(note), "1", { via: "hold-card" })).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(one.replies).toEqual(["allow"]);
  });

  test("the shadow cached a hold's adopted ask, a second hold of its family arrived on a prepare read: the cached card is refused and the note is not adopted", async () => {
    const r = rig(SUB_ONE);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const cached = r.poll()!;
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    r.pane.screen = SUB_TWO;
    expect(r.poll()?.channel).toBe("keys");
    expect(snapshot(r, cached)).toMatchObject({ state: "held", adopted: false });
    expect((await r.answer(cached, "1")).receipt?.outcome).toBe("refused");
    expect(one.replies).toEqual([]);
    expect(two.replies).toEqual([]);
  });

  test("a Write just answered, then a Bash permission inside the sent window: the Bash hold owns the screen, never the Write's id", async () => {
    const r = rig(WRITE);
    const write = r.open({ tool: "Write", input: writeInput(WRITE_BODY), cwd: CWD });
    const writeAsk = r.poll()!;
    expect(writeAsk.channel).toBe("hook");
    r.pane.beforeRead = (pane) => {
      if (write.replies.length > 0) pane.screen = decided("Write(docs/lab-notes.md)");
    };
    expect((await r.answer(writeAsk, "1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    r.pane.beforeRead = null;
    const bash = r.open(subTouch("agent-1", "sub-one.txt"));
    r.pane.screen = SUB_ONE;
    const ask = r.poll()!;
    expect(ask.channel).toBe("hook");
    expect(ask.id).not.toBe(writeAsk.id);
    expect(snapshot(r, ask)).toMatchObject({ askId: ask.id, adopted: true, tool: "Bash" });
    r.pane.beforeRead = (pane) => {
      if (bash.replies.length > 0) pane.screen = decided("Bash(touch sub-one.txt)");
    };
    expect((await r.answer(ask, "1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(bash.replies).toEqual(["allow"]);
  });

  test("a Write just answered, then a Bash permission no hook holds inside the sent window: the screen is a keys ask", () => {
    const r = rig(WRITE);
    const write = r.open({ tool: "Write", input: writeInput(WRITE_BODY), cwd: CWD });
    const writeAsk = r.poll()!;
    r.holds.holdsOn(PANE)[0]!.state = "answering";
    expect(r.holds.decide(r.holds.holdsOn(PANE)[0]!, "allow")).toBe(true);
    expect(write.replies).toEqual(["allow"]);
    r.pane.screen = BASH;
    const ask = r.poll()!;
    expect(ask.channel).toBe("keys");
    expect(ask.id).not.toBe(writeAsk.id);
  });

  test("a Write just answered, no dialog on the screen, a subagent's request waits inside the sent window: the Surface carries the request that waits", async () => {
    const r = rig(WRITE);
    const write = r.open({ tool: "Write", input: writeInput(WRITE_BODY), cwd: CWD });
    const writeAsk = r.poll()!;
    r.pane.beforeRead = (pane) => {
      if (write.replies.length > 0) pane.screen = decided("Write(docs/lab-notes.md)");
    };
    expect((await r.answer(writeAsk, "1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    r.pane.beforeRead = null;
    r.open(subTouch("agent-1", "sub-one.txt"));
    const ask = r.poll()!;
    expect(ask.id).not.toBe(writeAsk.id);
    expect(ask.id).toBe(r.held("agent-1").ask!.id);
    expect(snapshot(r, ask)).toMatchObject({ askId: ask.id, state: "held", input: `touch ${CWD}/sub-one.txt` });
  });

  test("the sent window still shields the closing dialog of the hold just answered", () => {
    const r = rig(WRITE);
    r.open({ tool: "Write", input: writeInput(WRITE_BODY), cwd: CWD });
    const writeAsk = r.poll()!;
    const held = r.holds.holdsOn(PANE)[0]!;
    held.state = "answering";
    expect(r.holds.decide(held, "allow")).toBe(true);
    // The dialog is still on the screen for a moment: it is never a keys ask.
    expect(r.poll()?.id).toBe(writeAsk.id);
  });
});

describe("S3: every two-hold case of the codex verdict (collie-dbb-r1)", () => {
  const editOf = (oldString: string, newString: string): string =>
    shownInput({ file_path: `${CWD}/docs/notes.txt`, old_string: oldString, new_string: newString }, HOLD.inputShown, HOLD.inputDetails.Edit);

  /** Both waiting before the first read: keys only, and each hold card answers its own request. */
  async function bothWaiting(screen: string, a: Partial<HoldRequest>, b: Partial<HoldRequest>): Promise<void> {
    const r = rig(screen);
    const first = r.open({ ...sub("agent-1"), ...a });
    const second = r.open({ ...sub("agent-2"), ...b });
    expectKeysOnly(r);
    expect((await r.card("agent-2")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(second.replies).toEqual(["allow"]);
    expect(first.replies).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  }

  /** One adopted first, then the other waits: the adoption ends and the old id decides nothing. */
  async function adoptedFirst(screen: string, a: Partial<HoldRequest>, b: Partial<HoldRequest>, next: string = screen): Promise<void> {
    const r = rig(screen);
    const first = r.open({ ...sub("agent-1"), ...a });
    const adopted = r.poll()!;
    expect(adopted.channel).toBe("hook");
    const second = r.open({ ...sub("agent-2"), ...b });
    r.pane.screen = next;
    expect((await r.answer(adopted, "1")).receipt?.outcome).toBe("refused");
    expectKeysOnly(r);
    expect(first.replies).toEqual([]);
    expect(second.replies).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  }

  test("P1 hold.ts:298: a shorter Write and a longer Write with a frame character, both waiting", async () => {
    await bothWaiting(WRITE_SUB, { tool: "Write", input: writeInput("heading\n") }, { tool: "Write", input: writeInput("heading\nleft \u2502 right\n") });
  });

  test("P1 hold.ts:337: a deleted line is no proof: todo to draft adopted, then draft to final waits", async () => {
    await adoptedFirst(EDIT_SUB, { tool: "Edit", input: editOf("todo", "draft") }, { tool: "Edit", input: editOf("draft", "final") });
  });

  test("P1 hold.ts:338: a short replacement after a long prefix, alpha and alphabeta, both waiting", async () => {
    await bothWaiting(EDIT_SUB, { tool: "Edit", input: editOf("old", "alpha") }, { tool: "Edit", input: editOf("old", "alphabeta") });
  });

  test('P1 ask.ts:326: `touch "a b.txt"` adopted, then `touch "ab.txt"` waits and shows', async () => {
    await adoptedFirst(subBash('touch "a b.txt"'), { input: 'touch "a b.txt"' }, { input: 'touch "ab.txt"' }, subBash('touch "ab.txt"'));
  });

  test("P1 ask.ts:326: `echo one` adopted, then a two-line `echo one` / `echo two` waits", async () => {
    await adoptedFirst(subBash("echo one"), { input: "echo one" }, { input: "echo one\necho two" });
  });

  test("P1 hold.ts:317: an Edit that replaces every TODO adopted, then one that replaces a single TODO waits", async () => {
    await adoptedFirst(EDIT_SUB, { tool: "Edit", input: editInput("DONE", true) }, { tool: "Edit", input: editInput("DONE") });
  });

  test("P1 ask.ts:660: sub-one and sub-two both waiting, the screen shows sub-two: the screen card is a keys ask bound to sub-two's rows", async () => {
    const r = rig(SUB_TWO);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    const keys = expectKeysOnly(r);
    // The screen moved back to sub-one before the tap: the keys ask's rows are not on the screen, nothing is sent.
    r.pane.screen = SUB_ONE;
    expect((await r.answer(keys, "1")).receipt?.outcome).toBe("refused");
    expect(r.pane.keysSeen).toEqual([]);
    expect(one.replies).toEqual([]);
    expect(two.replies).toEqual([]);
  });

  test("P2 hold.ts:312: a Write with a `[content: example]` line adopted, then a Write of another body waits", async () => {
    await adoptedFirst(WRITE_SUB, { tool: "Write", input: writeInput(WRITE_BODY) }, { tool: "Write", input: writeInput("first\n[content: example]\nred\n") });
  });

  test("P2 hold.ts:526: a hold card that answered leaves no keys ask live for its dialog", async () => {
    const r = rig(SUB_TWO);
    const one = r.open(subTouch("agent-1", "sub-one.txt"));
    const two = r.open(subTouch("agent-2", "sub-two.txt"));
    const keys = expectKeysOnly(r);
    expect((await r.card("agent-2")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(two.replies).toEqual(["allow"]);
    // The screen still shows sub-two's dialog for a moment: the keys card drawn for it is refused.
    expect((await r.answer(keys, "1")).receipt?.outcome).toBe("refused");
    expect(r.pane.keysSeen).toEqual([]);
    expect(one.replies).toEqual([]);
  });

  test("P2 ask.ts:660: an adopted Write whose preview folds stays live and answerable", async () => {
    const r = rig(WRITE);
    const conn = r.open({ tool: "Write", input: writeInput(WRITE_BODY), cwd: CWD });
    const ask = r.poll()!;
    expect(ask.channel).toBe("hook");
    r.pane.screen = WRITE.split("\n")
      .filter((row) => !/^\s+[345] /u.test(row))
      .join("\n");
    expect(r.poll()?.id).toBe(ask.id);
    expect(r.poll()?.id).toBe(ask.id);
    r.pane.beforeRead = (pane) => {
      if (conn.replies.length > 0) pane.screen = decided("Write(docs/lab-notes.md)");
    };
    expect((await r.answer(ask, "1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
  });
});

describe("a single held permission behaves as before", () => {
  async function keeps(screen: string, over: Partial<HoldRequest>, after: string, reads = 3): Promise<void> {
    const r = rig(screen);
    const conn = r.open(over);
    const ask = r.poll()!;
    expect(ask.channel).toBe("hook");
    expect(r.holds.note(PANE)).toMatchObject({ askId: ask.id, adopted: true });
    for (let i = 0; i < reads; i += 1) expect(r.poll()?.id).toBe(ask.id);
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

  test("a multi-line command", async () => {
    const screen = BASH.split("\n")
      .map((row) => (/^\s{3}mkfifo fixture-fifo\s*$/u.test(row) ? "   echo one\n   echo two" : row))
      .join("\n");
    expect(screen).toContain("   echo two");
    await keeps(screen, { input: "echo one\necho two" }, decided("Bash(echo one)"));
  });

  test("a subagent's Bash request", async () => {
    await keeps(SUB_ONE, subTouch("agent-1", "sub-one.txt"), decided("Bash(touch sub-one.txt)"));
  });

  test("an Edit preview", async () => {
    await keeps(EDIT, { tool: "Edit", input: editInput("lab notes scratch, edited"), cwd: CWD }, decided("Update(docs/notes.txt)"));
  });

  test("a Write preview whose body the dialog folds: adopted by its path, as before", async () => {
    const folded = WRITE.split("\n")
      .filter((row) => !/^\s+[345] /u.test(row))
      .join("\n");
    expect(folded).not.toContain("3 This is a throwaway");
    await keeps(folded, { tool: "Write", input: writeInput(WRITE_BODY), cwd: CWD }, decided("Write(docs/lab-notes.md)"));
  });

  test("an Edit preview that scrolls: rows printed above move the dialog, the hold keeps it", async () => {
    const r = rig(EDIT);
    const conn = r.open({ tool: "Edit", input: editInput("lab notes scratch, edited"), cwd: CWD });
    const ask = r.poll()!;
    expect(ask.channel).toBe("hook");
    const rows = EDIT.split("\n");
    r.pane.screen = ["  \u23bf  Read 1 file", "", ...rows.slice(4)].join("\n");
    expect(r.poll()?.id).toBe(ask.id);
    r.pane.screen = [...rows.slice(0, 2), "", "", ...rows.slice(2)].join("\n");
    expect(r.poll()?.id).toBe(ask.id);
    r.pane.beforeRead = (pane) => {
      if (conn.replies.length > 0) pane.screen = decided("Update(docs/notes.txt)");
    };
    expect((await r.answer(ask, "1")).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
  });

  test("a long command the dialog cuts: never adopted, its hold card answers it", async () => {
    const long = `${"echo sample-chunk-of-a-long-command && ".repeat(6)}true`;
    const cutRow = `   ${long.slice(0, 120)}\u2026`;
    const screen = BASH.split("\n")
      .map((row) => (/^\s{3}mkfifo fixture-fifo\s*$/u.test(row) ? cutRow : row))
      .join("\n");
    expect(screen).toContain(cutRow);
    const r = rig(screen);
    const conn = r.open({ input: long });
    expect(r.poll()!.channel).toBe("keys");
    const note = r.holds.note(PANE)!;
    expect(note).toMatchObject({ state: "held", adopted: false });
    expect((await r.answer(holdAskOfNote(note), "1", { via: "hold-card" })).receipt).toMatchObject({ outcome: "sent", decision: "allow" });
    expect(conn.replies).toEqual(["allow"]);
  });
});
