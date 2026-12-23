// A send whose probe character the agent drew and whose Backspace it did not draw in time (collie-qyj, 2026-12-23).
// The first message to a Claude Code started three minutes before, on a host with load 50, ended `probe_failed`:
// "The box held a draft ... Backspace did not give the box back as it was". The draft was Collie's own probe
// character: the box was empty but for the grey suggestion, and the next send went. The fake pane draws the probe
// at once and then nothing for a while; what it is sent waits in the terminal and is drawn in order.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxOutcome } from "../mux/types.ts";
import { profileFor } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { KeyGate } from "./key-gate.ts";
import { PROBE_MARKER } from "./probe-marker.ts";
import { LATE_SEND_MAX_MS, RowRing, SendProtocol, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const P = PROBE_MARKER;
const ESC = "\u001b";
const RULE = "\u2500".repeat(80);
const FAINT_SUGGESTION = `${ESC}[2mTry "fix lint errors"${ESC}[0m`;

/** An idle Claude Code box with its grey suggestion, which stops drawing for `freeze` ms at each Backspace it is sent. */
class SlowPane {
  box = "";
  submitted: string[] = [];
  keys: string[] = [];
  freeze = 0;
  /** The box is in shell mode: a `!` stands where the prompt mark was. */
  shell = false;
  /** Every Backspace is lost on the way. */
  losesBackspace = false;
  /** When Claude Code's survey opens over the box; it takes a digit typed after that as its answer. */
  surveyAt = Infinity;
  private frozenUntil = 0;
  private waiting: string[] = [];
  private reads = 0;

  constructor(private readonly clock: { now: number }) {}

  readGrid = (paneId: string): Promise<MuxOutcome<MuxGrid>> => {
    this.drain();
    const inside = this.box === "" ? FAINT_SUGGESTION : this.box;
    const survey = this.clock.now >= this.surveyAt ? ["\u25cf How is Claude doing this session? (optional)", "  1: Bad    2: Fine   3: Good   0: Dismiss", ""] : [];
    const text = ["\u25cf Ready.", "", ...survey, RULE, `${this.shell ? "!" : "\u276f"}\u00a0${inside}`, RULE, "  ? for shortcuts"].join("\n");
    return Promise.resolve(muxOk({ paneId, text, truncated: false, revision: ++this.reads }));
  };

  typed: string[] = [];

  typeText = (_paneId: string, text: string): Promise<MuxAck> => {
    this.typed.push(text);
    this.waiting.push(text);
    this.drain();
    return Promise.resolve(muxAck());
  };

  writeKeys = (_paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    for (const key of keys) {
      this.keys.push(key);
      if (key === "Backspace" && this.losesBackspace) continue;
      if (key === "Backspace" && this.freeze > 0) {
        this.frozenUntil = Math.max(this.frozenUntil, this.clock.now + this.freeze);
        this.freeze = 0;
      }
      this.waiting.push(`<${key}>`);
    }
    this.drain();
    return Promise.resolve(muxAck());
  };

  private drain(): void {
    if (this.clock.now < this.frozenUntil) return;
    for (const item of this.waiting.splice(0)) {
      if (item === "<Backspace>") this.box = this.box.slice(0, -1);
      else if (item === "<Enter>") {
        if (this.box !== "") this.submitted.push(this.box);
        this.box = "";
      } else this.box += item;
    }
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-late-backspace-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

function rig() {
  const clock = { now: 1_000_000 };
  const now = (): number => clock.now;
  const pane = new SlowPane(clock);
  const protocol = new SendProtocol({
    mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.typeText },
    gate: new KeyGate(pane, now),
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile: (harness: string) => Promise.resolve(profileFor(harness, "2.1.357", { log: () => undefined })),
    generation: () => "gen-1",
    now,
    sleep: (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const send = (text: string): Promise<SendAnswer> =>
    protocol.handle({ id: `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, text, mode: "send" }, { session: "main", paneId: "w2:p1", harness: "claude" });
  return { pane, clock, send };
}

describe("a probe the agent drew, and a Backspace it draws late", () => {
  test("the first send goes on one tap when the Backspace is drawn some seconds late", async () => {
    for (const freeze of [0, 1_500, 4_000, 6_500]) {
      const { pane, clock, send } = rig();
      const from = clock.now;
      pane.freeze = freeze;
      expect((await send("hello there")).receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
      expect(pane.submitted).toEqual(["hello there"]);
      expect(pane.box).toBe("");
      expect(clock.now - from).toBeLessThan(LATE_SEND_MAX_MS);
    }
  });

  test("an agent frozen past the wait: the refusal names the agent, not a draft, and a repeat types nothing more", async () => {
    const { pane, clock, send } = rig();
    pane.freeze = 40_000;
    const from = clock.now;
    const first = await send("hello there");
    expect(clock.now - from).toBeLessThan(LATE_SEND_MAX_MS);
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: ["probe", "Backspace"] });
    expect(first.cause).toBe("not_drawing");
    clock.now += 3_000;
    const second = await send("hello there");
    expect(second.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: [] });
    expect(second.cause).toBe("not_drawing");
    expect(pane.keys).toEqual(["Backspace"]);
    expect(pane.submitted).toEqual([]);
    clock.now = from + 45_000;
    expect((await send("hello there")).receipt?.outcome).toBe("sent");
    expect(pane.submitted).toEqual(["hello there"]);
    expect(pane.box).toBe("");
  });

  test("a survey that opens during the wait is not answered by the message", async () => {
    const { pane, clock, send } = rig();
    pane.freeze = 5_000;
    pane.surveyAt = clock.now + 3_000;
    const first = await send("2");
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: ["probe", "Backspace"] });
    expect(first.cause).toBe("not_drawing");
    expect(pane.typed).toEqual([P]);
    expect(pane.box).toBe("");
  });

  test("a lost Backspace leaves room for one of the phone's own tries, which go on for 90 s", async () => {
    const { pane, clock, send } = rig();
    pane.losesBackspace = true;
    const from = clock.now;
    expect((await send("hello there")).cause).toBe("not_drawing");
    pane.losesBackspace = false;
    let last = await send("hello there");
    while (last.receipt?.outcome !== "sent" && clock.now - from < 85_000) {
      clock.now += 4_000;
      last = await send("hello there");
    }
    expect(last.receipt?.outcome).toBe("sent");
    expect(clock.now - from).toBeLessThan(60_000);
    expect(pane.submitted).toEqual(["hello there"]);
  });

  test("a repeat that waited for the Backspace and then for its own probe still ends in time", async () => {
    for (const [first, second] of [[14_000, 3_000], [16_000, 6_500], [17_500, 6_500]] as const) {
      const { pane, clock, send } = rig();
      pane.freeze = first;
      expect((await send("hello there")).cause).toBe("not_drawing");
      clock.now += 2_000;
      pane.freeze = second;
      const from = clock.now;
      await send("hello there");
      expect(clock.now - from).toBeLessThan(LATE_SEND_MAX_MS);
      expect(pane.submitted.length).toBeLessThanOrEqual(1);
    }
  });

  test("an agent that wakes during the repeat takes the message once", async () => {
    const { pane, clock, send } = rig();
    pane.freeze = 14_000;
    expect((await send("hello there")).cause).toBe("not_drawing");
    clock.now += 4_000;
    expect((await send("hello there")).receipt?.outcome).toBe("sent");
    expect(pane.submitted).toEqual(["hello there"]);
    expect(pane.box).toBe("");
  });

  test("a Backspace that was lost: the wait for it ends, and a later send takes the character out", async () => {
    const { pane, clock, send } = rig();
    pane.losesBackspace = true;
    expect((await send("hello there")).cause).toBe("not_drawing");
    expect(pane.box).toBe(P);
    pane.losesBackspace = false;
    clock.now += 31_000;
    expect((await send("hello there")).receipt?.outcome).toBe("sent");
    expect(pane.submitted).toEqual(["hello there"]);
    expect(pane.box).toBe("");
  });

  // Upstream 01e81789e (#965) quotes a shell line with its mark. The reads of a late Backspace come before that
  // refusal, so the quote must hold the mark and the line, and never Collie's own character.
  test("a shell line in the box while the Backspace is late: nothing is sent, and the quote holds its mark", async () => {
    for (const [freeze, pause] of [[0, 0], [300, 0], [4_000, 1_000], [20_000, 3_000]] as const) {
      const { pane, clock, send } = rig();
      pane.shell = true;
      pane.box = "ls -1 src";
      pane.freeze = freeze;
      const first = await send("ls -1 src");
      expect(first.receipt?.outcome).toBe("refused");
      if (freeze <= 300) expect(first.draftText).toBe("! ls -1 src");
      else expect(first.draftText).toBeUndefined();
      clock.now += pause;
      await send("ls -1 src");
      clock.now += 40_000;
      const last = await send("ls -1 src");
      expect(last.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
      expect(last.draftText).toBe("! ls -1 src");
      expect(pane.submitted).toEqual([]);
      await pane.readGrid("w2:p1");
      expect(pane.box.replace(P, "")).toBe("ls -1 src");
    }
  });

  test("a shell line typed at the desk after a late Backspace is quoted with its mark, not sent", async () => {
    const { pane, clock, send } = rig();
    pane.freeze = 14_000;
    expect((await send("ls -1 src")).cause).toBe("not_drawing");
    clock.now += 14_000;
    await pane.readGrid("w2:p1");
    pane.shell = true;
    pane.box = "ls -1 src";
    const refused = await send("ls -1 src");
    expect(refused.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
    expect(refused.draftText).toBe("! ls -1 src");
    expect(pane.submitted).toEqual([]);
    expect(pane.box).toBe("ls -1 src");
  });
});
