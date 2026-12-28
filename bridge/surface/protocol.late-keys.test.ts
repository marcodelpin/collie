// Sends to a Claude Code 2.1.314 pane whose input box shows typed keys late, under the agents footer
// (#623, 2026-10-30, Collie 1.24.3 on Herdr). A subagent ran for eleven minutes (`◯ general-purpose
// Loading Monitor tool schema`), and three sends in ten seconds ended `probe_failed` with the box empty
// (`saw=idle/none/empty`): the probe character did not show while the probe read. The fourth found a
// draft (`saw=idle/none/draft`), and its proof ended "an input box that does not take keys … may need a
// redraw". The report's screen shows why: the mode row lacks `· ↓ to manage`, which Claude Code draws
// only over an empty box, so the box held text by then, and the only text anyone typed was Collie's
// probes. The agent took the keys and drew them seconds later.
//
// The lab (2026-10-31, `~/.cache/collie-lab/m80-01-lab`, Claude Code 2.1.314 on a scratch Herdr 0.9.5,
// 282 columns, a background subagent and the agents footer up) gave the same receipts word for word
// once the Claude process was held for two seconds around each send, and none while it ran freely: the
// footer itself never kept a probe out of the box.
//
// Since M80 spec 09 (2026-11-01) a probe that shows nowhere on an idle pane reads on for the late-probe
// window (LATE_PROBE): an agent that draws the probe inside it takes the first send. Since 2026-12-23
// (collie-elw) one busy past it gets a Backspace behind the probe, so no probe character waits in the terminal.
//
// The screen is the reporter's own bottom rows (web/src/fixtures/surface/claude--v2-1-314-agents-footer-
// late-probes--w282.txt), over a box the fake pane draws. A busy pane keeps every text and key in the
// terminal's buffer and draws them, in order, once it is free again.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, muxRefused, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { profileFor } from "../../web/src/lib/surface/profile.ts";
import { STALE_SCREEN, type SendAnswer } from "../../web/src/lib/surface/send.ts";
import { PANE_WRITE_BUDGET_MS } from "../crew/peer-client.ts";
import { KeyGate } from "./key-gate.ts";
import { PROBE_MARKER } from "./probe-marker.ts";
import { BOUNDS, LATE_PROBE, LATE_READS, LATE_SEND_MAX_MS, LOCK_BOUND_MS, RowRing, S0_USUAL_MS, SendProtocol, SessionLocks, type SendRequest } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const SURFACE = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "surface");
/** The reporter's screen: the box held the three late probe characters, the agents footer under it. */
const CAPTURE = readFileSync(join(SURFACE, "claude--v2-1-314-agents-footer-late-probes--w282.txt"), "utf8");
const P = PROBE_MARKER;
const RULE = /^─{8,}$/u;
/** Claude Code adds this hint to the mode row while the box is empty, and drops it once the box holds text. */
const HINT = " · ↓ to manage";

interface Clock {
  now: number;
}

/** The captured screen, its box drawn from what reached the agent; while busy, nothing reaches it yet. */
class BusyClaudePane {
  box: string;
  submitted: string[] = [];
  keysSeen: string[] = [];
  /** The agent draws nothing it is sent before this time on the clock. */
  busyUntil = 0;
  /** Claude Code's shell mode: `!` in place of the prompt marker. A Backspace on an empty box leaves it. */
  shell = false;
  /** Rows drawn under everything else, by the clock. */
  under: () => readonly string[] = () => [];
  /** The multiplexer refuses every key press. */
  refuseKeys = false;
  /** The status row of a running turn stands over the box. */
  running = false;
  /** The agent goes quiet for this long when the first Backspace arrives, before it draws it. */
  busyAfterBackspaceMs = 0;
  /** What one read of the pane costs on the clock: a loaded machine. */
  readMs = 0;
  private readonly head: string[];
  private readonly rule: string;
  private readonly modeRow: string;
  private readonly footer: string[];
  private readonly buffered: Array<{ readonly text: string } | { readonly key: string }> = [];
  private reads = 0;

  constructor(
    capture: string,
    private readonly clock: Clock,
  ) {
    const rows = capture.replace(/\r/gu, "").split("\n");
    while (rows.length > 0 && rows.at(-1)!.trim() === "") rows.pop();
    const bottom = rows.findLastIndex((row) => RULE.test(row));
    const top = rows.slice(0, bottom).findLastIndex((row) => RULE.test(row));
    if (top < 0 || bottom !== top + 2) throw new Error("the capture has no one-row box");
    this.head = rows.slice(0, top);
    this.rule = rows[top]!;
    this.box = rows[top + 1]!.replace(/^❯ ?/u, "");
    this.modeRow = rows[bottom + 1]!;
    this.footer = rows.slice(bottom + 2);
  }

  /** The mode row with the hint over an empty box: the hint takes its width out of the padding. */
  private mode(): string {
    if (this.box !== "") return this.modeRow;
    const at = this.modeRow.indexOf("shell") + "shell".length;
    const rest = this.modeRow.slice(at);
    return `${this.modeRow.slice(0, at)}${HINT}${rest.slice(HINT.length)}`;
  }

  private render(): string {
    const head = this.running ? [...this.head, "\u273b Wibbling\u2026 (4s \u00b7 \u2193 304 tokens \u00b7 esc to interrupt)", ""] : this.head;
    return [...head, this.rule, `${this.shell ? "!" : "\u276f"} ${this.box}`, this.rule, this.mode(), ...this.footer, ...this.under()].join("\n");
  }

  /** Once the agent is free, it draws what waited in the terminal, in order. */
  private drain(): void {
    if (this.clock.now < this.busyUntil) return;
    for (const item of this.buffered.splice(0)) {
      if ("text" in item) this.apply(item.text);
      else this.press(item.key);
    }
  }

  private apply(text: string): void {
    this.box += text;
  }

  private press(key: string): void {
    if (key === "Backspace" && this.box === "") this.shell = false;
    else if (key === "Backspace") this.box = [...this.box].slice(0, -1).join("");
    else if (key === "Enter" && this.box.length > 0) {
      this.submitted.push(this.box);
      this.box = "";
    }
  }

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.reads++;
    this.clock.now += this.readMs;
    this.drain();
    return Promise.resolve(muxOk({ paneId, text: this.render(), truncated: false, revision: this.reads }));
  };

  typeText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    this.buffered.push({ text });
    this.drain();
    return Promise.resolve(muxAck());
  };

  pasteText = (paneId: string, text: string): Promise<MuxAck> => this.typeText(paneId, text);

  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    if (this.refuseKeys) return Promise.resolve(muxRefused("no"));
    for (const key of keys) {
      if (key === "Backspace" && this.busyAfterBackspaceMs > 0) {
        this.busyUntil = this.clock.now + this.busyAfterBackspaceMs;
        this.busyAfterBackspaceMs = 0;
      }
      this.keysSeen.push(key);
      this.buffered.push({ key });
    }
    this.drain();
    return Promise.resolve(muxAck());
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-late-keys-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

/** A protocol on a Claude Code 2.1.314 pane drawn from the capture, with `box` in its box. */
function rig(box: string) {
  const clock: Clock = { now: 1_000_000 };
  const pane = new BusyClaudePane(CAPTURE, clock);
  pane.box = box;
  const now = (): number => clock.now;
  const protocol = new SendProtocol({
    mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.pasteText },
    gate: new KeyGate(pane, now),
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile: (harness: string) => Promise.resolve(profileFor(harness, "2.1.314", { log: () => undefined })),
    generation: () => "gen-1",
    now,
    sleep: (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const send = (text: string, over: Partial<SendRequest> = {}): Promise<SendAnswer> =>
    protocol.handle({ id: `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, text, mode: "send", ...over }, { session: "main", paneId: "w2:p1", harness: "claude" });
  return { pane, clock, send };
}

describe("Claude Code 2.1.314 under its agents footer, a box that shows keys late (#623)", () => {
  test("the reporter's screen reads idle with no modal: the agents footer is not a dialog, and the late probes are a draft", async () => {
    const { send } = rig(`${P}${P}${P}`);
    expect((await send("", { mode: "prepare" })).surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
  });

  test("with the box empty and the agent drawing at once, a send goes on one tap", async () => {
    const { pane, send } = rig("");
    expect((await send("", { mode: "prepare" })).surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect(pane.submitted).toEqual(["hello there"]);
  });

  test("with the late-probe window the report's first send lands: the agent drew its probe 2 s late (M80 spec 09)", async () => {
    const { pane, clock, send } = rig("");
    pane.busyUntil = clock.now + 2_000;
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect(answer.receipt?.gapsMs.probe).toBeGreaterThan(2_000);
    expect(pane.submitted).toEqual(["hello there"]);
    expect(pane.box).toBe("");
  });

  test("three sends to an agent frozen past the window, then an Enter from the Keys pad, then it wakes: nothing is submitted, the box is empty, and the message lands once", async () => {
    const { pane, clock, send } = rig("");
    // Measured 2026-12-23: an idle agent partly swapped out drew nothing for about a minute.
    pane.busyUntil = clock.now + 60_000;
    for (const gap of [0, 3_400, 3_100]) {
      clock.now += gap;
      const answer = await send("hello there");
      expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: ["probe", "Backspace"], saw: { turn: "idle", modal: "none", composer: "empty" } });
      expect(answer.receipt?.detail).toBe("The agent is not drawing yet, so nothing of your message was typed. Send it again in a moment.");
      expect(answer.receipt?.gapsMs.probe).toBeGreaterThanOrEqual(LATE_PROBE.ms - 200);
      expect(answer.cause).toBe("not_drawing");
      expect(answer.offers).toEqual(["keys"]);
    }
    await pane.writeKeys("w2:p1", ["Enter"]);
    expect(clock.now).toBeLessThan(pane.busyUntil);
    clock.now = pane.busyUntil;
    expect((await send("", { mode: "prepare" })).surface).toMatchObject({ turn: "idle", composer: "empty" });
    expect(pane.box).toBe("");
    expect(pane.submitted).toEqual([]);
    expect((await send("hello there")).receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect(pane.submitted).toEqual(["hello there"]);
  });

  test("an agent that wakes in the middle of a send takes the message once, whatever waited before it", async () => {
    for (const wakes of [500, 2_500, 5_500, 6_900]) {
      const { pane, clock, send } = rig("");
      pane.busyUntil = clock.now + 30_000;
      expect((await send("hello there")).cause).toBe("not_drawing");
      pane.busyUntil = clock.now + wakes;
      expect((await send("hello there")).receipt?.outcome).toBe("sent");
      expect(pane.submitted).toEqual(["hello there"]);
      expect(pane.box).toBe("");
    }
  });

  test("a shell-mode box keeps its mode: the Backspace takes the probe, never the mode", async () => {
    const { pane, clock, send } = rig("");
    pane.shell = true;
    expect((await send("", { mode: "prepare" })).surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    pane.busyUntil = clock.now + 30_000;
    expect((await send("!ls", { mode: "command" })).cause).toBe("not_drawing");
    clock.now = pane.busyUntil;
    expect((await send("", { mode: "prepare" })).surface).toMatchObject({ composer: "empty" });
    expect(pane.box).toBe("");
    expect(pane.shell).toBe(true);
  });

  test("a dialog on the last read gets no Backspace, and the refusal says the character may remain", async () => {
    const { pane, clock, send } = rig("");
    pane.busyUntil = clock.now + 30_000;
    const asked = clock.now + 4_000;
    pane.under = () => (clock.now < asked ? [] : [" Do you want to proceed?", " \u276f 1. Yes", "   2. No", "", " Enter to confirm \u00b7 Esc to cancel"]);
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "refused", keys: ["probe"] });
    expect(answer.cause).toBeUndefined();
    expect(answer.receipt?.detail).toContain("may remain in the box");
    expect(pane.keysSeen).toEqual([]);
  });

  test("a Backspace the multiplexer refused promises nothing: the character may remain", async () => {
    const { pane, clock, send } = rig("");
    pane.busyUntil = clock.now + 30_000;
    pane.refuseKeys = true;
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
    expect(answer.cause).toBeUndefined();
    expect(answer.receipt?.detail).toContain("may remain in the box");
  });

  test("a send that waited for a late probe answers inside the phone's and the crew lead's own limits", async () => {
    expect(LATE_SEND_MAX_MS).toBeLessThan(PANE_WRITE_BUDGET_MS);
    expect(PANE_WRITE_BUDGET_MS).toBeLessThan(20_000);
    // S0's bound is long for a slow machine; a send whose S0 was quick gives the rest of it to the late window.
    expect(LOCK_BOUND_MS - (BOUNDS.s0.ms - S0_USUAL_MS) + LATE_PROBE.ms).toBeLessThanOrEqual(LATE_SEND_MAX_MS);
    expect(LOCK_BOUND_MS + LATE_READS.ms).toBeLessThanOrEqual(LATE_SEND_MAX_MS);
    // The whole wait, on the clock: the refusal, and a send whose agent wakes at the end of the window.
    for (const busy of [30_000, 6_900]) {
      const { pane, clock, send } = rig("");
      const from = clock.now;
      pane.busyUntil = from + busy;
      await send("hello there");
      expect(clock.now - from).toBeLessThan(LATE_SEND_MAX_MS);
    }
  });

  for (const readMs of [600, 1_200, 1_900]) {
    test(`reads of ${String(readMs)} ms each and an agent that draws late: the send still ends in time, and types nothing twice`, async () => {
      for (const busy of [30_000, 6_900, 2_000]) {
        const { pane, clock, send } = rig("");
        pane.readMs = readMs;
        const from = clock.now;
        pane.busyUntil = from + busy;
        const answer = await send("hello there");
        expect(clock.now - from).toBeLessThan(LATE_SEND_MAX_MS + 2 * readMs);
        clock.now = Math.max(clock.now, pane.busyUntil);
        await send("", { mode: "prepare" });
        expect(pane.submitted).toEqual(answer.receipt?.outcome === "sent" ? ["hello there"] : []);
      }
    });
  }

  test("probe characters an older send left in the box, on an agent busy again: the refusal says to wait, not to redraw", async () => {
    const { pane, clock, send } = rig(`${P}${P}${P}`);
    pane.busyUntil = clock.now + 30_000;
    const fourth = await send("hello there");
    expect(fourth.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: ["probe"], saw: { turn: "idle", modal: "none", composer: "draft" } });
    expect(fourth.cause).toBe("late_keys");
    expect(fourth.receipt?.detail).toContain("the agent took those keys but showed them late, so it may be busy. Wait a moment, then send again.");
    expect(fourth.receipt?.detail).not.toContain(STALE_SCREEN);
    expect(fourth.offers).toEqual(["keys"]);
    expect(pane.submitted).toEqual([]);

    // Once the agent draws again, the next send takes Collie's four characters out and goes.
    clock.now = pane.busyUntil;
    const fifth = await send("hello there");
    expect(fifth.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted).toEqual(["hello there"]);
    expect(pane.box).toBe("");
  });

  test("a person's draft in a box that shows keys late still reads as a stale screen: only Collie's own characters prove a late box", async () => {
    const { pane, clock, send } = rig(`note ${P}`);
    pane.busyUntil = clock.now + 10_000;
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
    expect(answer.cause).toBe("stale_screen");
    expect(answer.receipt?.detail).toContain(STALE_SCREEN);
    expect(pane.submitted).toEqual([]);
  });

  // A busy machine, not a busy agent: the bridge's own reads come back late, in a running turn too.
  for (const lateMs of [1_000, 2_500]) {
    test(`in a running turn, a probe drawn ${String(lateMs)} ms late still sends on the first tap`, async () => {
      const { pane, clock, send } = rig("");
      pane.running = true;
      expect((await send("", { mode: "prepare" })).surface).toMatchObject({ turn: "running", composer: "empty" });
      pane.busyUntil = clock.now + lateMs;
      const answer = await send("wait, not that file");
      expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
      expect(pane.submitted).toEqual(["wait, not that file"]);
      expect(pane.box).toBe("");
    });
  }

  test("a Backspace drawn 2.5 s late still sends, and only the message is submitted", async () => {
    const { pane, clock, send } = rig("");
    pane.running = true;
    pane.busyAfterBackspaceMs = 2_500;
    const answer = await send("hello there");
    void clock;
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect(pane.submitted).toEqual(["hello there"]);
  });

  test("a probe that never shows in a running turn is refused, with nothing but the probe typed", async () => {
    const { pane, clock, send } = rig("");
    pane.running = true;
    pane.busyUntil = clock.now + 30_000;
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: ["probe"] });
    expect(pane.submitted).toEqual([]);
  });

  test("a dialog that opens while the Backspace is late gets nothing of the message", async () => {
    for (const running of [true, false]) {
      const { pane, clock, send } = rig("");
      pane.running = running;
      pane.busyAfterBackspaceMs = 2_500;
      const asked = clock.now + 1_500;
      pane.under = () => (clock.now < asked ? [] : [" Do you want to proceed?", " \u276f 1. Yes", "   2. No", "", " Enter to confirm \u00b7 Esc to cancel"]);
      const answer = await send("hello there");
      expect(answer.receipt?.outcome).toBe("refused");
      expect(pane.keysSeen).toEqual(["Backspace"]);
      expect(pane.submitted).toEqual([]);
      expect(pane.box).toBe("");
    }
  });
});
