// A box in shell mode (collie-rwq, 2026-12-23): Claude Code paints a bare `!` in place of the prompt mark, and Enter
// runs what the box holds as a shell command. The frame leaves the mark out, so an empty box in shell mode read as a
// free box, and a message from the phone was typed there and run. The fake pane keeps apart what ran in the shell
// and what reached the agent.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxOutcome } from "../mux/types.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { findInputFrame } from "../../web/src/lib/surface/frame.ts";
import { loadProfiles, profileFor } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import type { Surface } from "../../web/src/lib/surface/surface.ts";
import { HoldStore } from "./holds.ts";
import { KeyGate } from "./key-gate.ts";
import { PROBE_MARKER } from "./probe-marker.ts";
import { shellMode } from "./shell-mode.ts";
import { RowRing, SendProtocol, SessionLocks, type SendRequest } from "./protocol.ts";
import { DIALOG } from "./protocol.rig.ts";
import { RequestStore } from "./requests.ts";

// Claude Code paints its rules, so the read carries styling and a draft is never taken for the grey suggestion.
// An empty box keeps the suggestion in shell mode too, after the `!` (2.1.356, read live 2026-12-23).
const RULE = `\u001b[38;2;136;136;136m${"\u2500".repeat(80)}\u001b[0m`;
const SUGGESTION = "\u001b[2m\u001b[39mTry \"fix lint errors\"\u001b[0m";
const TEXT = "rm the old build folder and start again";
const LIVE = ["\u273b Working\u2026 (12s \u00b7 esc to interrupt)", ""];

class Pane {
  box = "";
  shell = false;
  running = false;
  /** Enter does nothing: a send ends with its text in the box. */
  deafEnter = false;
  /** Texts and keys wait in the terminal and nothing is drawn. */
  frozen = false;
  dialog = false;
  /** The mark stays, whatever is pressed. */
  stuck = false;
  /** Runs once the box was written to, before the next read. */
  onType: ((text: string) => void) | null = null;
  /** Runs once keys were pressed, before the next read. */
  onKeys: (() => void) | null = null;
  readonly asMessage: string[] = [];
  readonly asShell: string[] = [];
  readonly typed: string[] = [];
  readonly keys: string[] = [];
  private waiting: string[] = [];
  private reads = 0;

  readGrid = (paneId: string): Promise<MuxOutcome<MuxGrid>> => {
    this.drain();
    const inside = this.box === "" ? SUGGESTION : this.box;
    const bottom = this.dialog
      ? DIALOG
      : [RULE, `${this.shell ? "!" : "\u276f"}\u00a0${inside}`, RULE, "  ? for shortcuts"];
    const text = ["\u25cf Ready.", "", ...(this.running ? LIVE : []), ...bottom].join("\n");
    return Promise.resolve(muxOk({ paneId, text, truncated: false, revision: ++this.reads }));
  };
  typeText = (_paneId: string, text: string): Promise<MuxAck> => {
    this.typed.push(text);
    this.waiting.push(text);
    this.drain();
    this.onType?.(text);
    return Promise.resolve(muxAck());
  };
  writeKeys = (_paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    this.keys.push(...keys);
    this.waiting.push(...keys.map((key) => `<${key}>`));
    this.drain();
    this.onKeys?.();
    return Promise.resolve(muxAck());
  };
  private drain(): void {
    if (this.frozen) return;
    for (const item of this.waiting.splice(0)) this.take(item);
  }
  private take(item: string): void {
    if (item === "<Backspace>") {
      if (this.box === "" && !this.stuck) this.shell = false;
      this.box = [...this.box].slice(0, -1).join("");
    } else if (item === "<Enter>") {
      if (this.deafEnter || this.box === "") return;
      (this.shell ? this.asShell : this.asMessage).push(this.box);
      this.box = "";
      this.shell = false;
    } else if (this.box === "" && !this.shell && item.startsWith("!")) {
      this.shell = true;
      this.box = item.slice(1);
    } else this.box += item;
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-shell-mode-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

function rig(steers = false) {
  const clock = { now: 1_000_000 };
  const now = (): number => clock.now;
  const pane = new Pane();
  const own = join(dir, String(++ids));
  const holds = new HoldStore(join(own, "held"), now);
  const start = (): SendProtocol =>
    new SendProtocol({
      mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.typeText },
      gate: new KeyGate(pane, now),
      store: new RequestStore(join(own, "sends"), now),
      locks: new SessionLocks(),
      ring: new RowRing(),
      profile: (harness: string) => {
        const profiles = loadProfiles();
        const base = profiles.get(harness)!;
        // No shipped profile has both a shell mark and a steer key: this one borrows the steer of another.
        const { steer, steerWitness, queueKey } = profiles.get("codex")!.keys;
        const keys = { ...base.keys, enterWhileRunning: "steers" as const, steer, steerWitness, queueKey };
        return Promise.resolve(profileFor(harness, "2.1.357", steers ? { log: () => undefined, profiles: new Map([[harness, { ...base, keys }]]) } : { log: () => undefined }));
      },
      generation: () => "gen-1",
      holds,
      now,
      sleep: (ms: number) => {
        clock.now += ms;
        return Promise.resolve();
      },
    });
  const at = { protocol: start() };
  const send = (text: string, over: Partial<SendRequest> = {}): Promise<SendAnswer> =>
    at.protocol.handle({ id: `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, text, mode: "send", fromPhone: true, ...over }, { session: "main", paneId: "w2:p1", harness: "claude" });
  const restart = (): void => {
    at.protocol = start();
  };
  return { pane, clock, holds, send, restart, at };
}

/** The refusal of an empty box in shell mode: the mark as the quote, Replace in one tap, nothing run and nothing left. */
function asked(answer: SendAnswer, pane: Pane): void {
  expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
  expect(answer.draftText).toBe("!");
  expect(answer.offers).toEqual(["replace", "cancel"]);
  expect(answer.rowsHash).toBeString();
  expect(pane.asShell).toEqual([]);
  expect(pane.asMessage).toEqual([]);
  expect(pane.typed).not.toContain(TEXT);
  expect(pane.box).toBe("");
  expect(pane.shell).toBe(true);
}

describe("a message never goes into an empty shell-mode box without a question", () => {
  test("a plain send is refused with the mark as the quote, and Replace leaves shell mode and sends a message", async () => {
    const { pane, send } = rig();
    pane.shell = true;
    const offer = await send(TEXT);
    asked(offer, pane);
    expect(pane.typed).toEqual([]);
    expect(pane.keys).toEqual([]);
    expect((await send(TEXT, { mode: "replace", rowsHash: offer.rowsHash })).receipt?.outcome).toBe("sent");
    expect(pane.asMessage).toEqual([TEXT]);
    expect(pane.asShell).toEqual([]);
  });

  test("a short text, a slash command, and a send into a running turn are asked about too", async () => {
    for (const [text, over, running] of [["ok", {}, false], ["/model", { mode: "command" }, false], [TEXT, {}, true]] as const) {
      const { pane, send } = rig();
      pane.shell = true;
      pane.running = running;
      asked(await send(text, over), pane);
      expect(pane.typed).toEqual([]);
    }
  });

  test("a steer into a running turn is asked about", async () => {
    const { pane, send } = rig(true);
    pane.shell = true;
    pane.running = true;
    const answer = await send(TEXT, { when: "steer" });
    // A version Collie may not trust with a steer would refuse before the box is read, and prove nothing.
    expect(answer.receipt?.reason).not.toBe("steer_unsupported");
    asked(answer, pane);
  });

  test("Replace after the shell line was emptied at the desk: the message goes to the agent, not to the shell", async () => {
    const { pane, send } = rig();
    pane.shell = true;
    pane.box = "ls -1 src";
    const offer = await send(TEXT);
    expect(offer.draftText).toBe("! ls -1 src");
    pane.box = "";
    expect((await send(TEXT, { mode: "replace", rowsHash: offer.rowsHash })).receipt?.outcome).toBe("sent");
    expect(pane.asShell).toEqual([]);
    expect(pane.asMessage).toEqual([TEXT]);
  });

  test("! typed at the desk once Replace emptied the box, or after the draft was emptied there: asked about (collie-5i5)", async () => {
    for (const when of ["cleared", "before"] as const) {
      const { pane, send } = rig();
      pane.box = "old words";
      const offer = await send(TEXT);
      expect(offer.receipt, when).toMatchObject({ outcome: "refused", reason: "draft_present" });
      let turned = false;
      const turn = (): void => {
        if (turned || pane.box !== "") return;
        turned = true;
        pane.shell = true;
      };
      if (when === "before") {
        pane.box = "";
        turn();
      } else pane.onKeys = turn;
      const again = await send(TEXT, { mode: "replace", rowsHash: offer.rowsHash });
      expect(turned, when).toBe(true);
      asked(again, pane);
      // The offer now shows the mark, so the same tap is a yes to it.
      expect((await send(TEXT, { mode: "replace", rowsHash: again.rowsHash })).receipt?.outcome, when).toBe("sent");
      expect([pane.asMessage, pane.asShell], when).toEqual([[TEXT], []]);
    }
  });

  test("an offer made before the bridge restarted is no yes to a mark typed since (collie-5i5)", async () => {
    const { pane, send, restart } = rig();
    pane.box = "old words";
    const offer = await send(TEXT);
    restart();
    pane.box = "";
    pane.shell = true;
    const again = await send(TEXT, { mode: "replace", rowsHash: offer.rowsHash });
    asked(again, pane);
    expect((await send(TEXT, { mode: "replace", rowsHash: again.rowsHash })).receipt?.outcome).toBe("sent");
  });

  test("Add to it after the shell line was emptied at the desk asks again", async () => {
    const { pane, send } = rig();
    pane.shell = true;
    pane.box = "ls -1 src";
    const offer = await send(TEXT);
    pane.box = "";
    asked(await send(TEXT, { mode: "append", rowsHash: offer.rowsHash }), pane);
  });

  test("a Replace whose Backspace does not end shell mode types nothing and offers again", async () => {
    const { pane, send } = rig();
    pane.shell = true;
    pane.stuck = true;
    const offer = await send(TEXT);
    asked(await send(TEXT, { mode: "replace", rowsHash: offer.rowsHash }), pane);
  });

  test("Collie's own leftover test character in shell mode is taken out, and the message is asked about", async () => {
    const { pane, send } = rig();
    pane.shell = true;
    pane.box = PROBE_MARKER;
    asked(await send(TEXT), pane);
  });

  test("a try refused as not drawing, then ! typed at the desk: the phone's next tries are asked about", async () => {
    const { pane, send } = rig();
    pane.frozen = true;
    expect((await send(TEXT)).cause).toBe("not_drawing");
    pane.frozen = false;
    await pane.readGrid("w2:p1");
    pane.shell = true;
    asked(await send(TEXT), pane);
    asked(await send(TEXT), pane);
  });

  test("! typed at the desk between the test character and the text: nothing is typed", async () => {
    const { pane, send } = rig();
    pane.onType = (text) => {
      if (text === PROBE_MARKER) pane.shell = true;
    };
    asked(await send("ok"), pane);
    expect(pane.typed).toEqual([PROBE_MARKER]);
  });

  test("a box that turns to shell mode while the text goes in gets no Enter", async () => {
    const { pane, send } = rig();
    pane.onType = (text) => {
      if (text === TEXT) pane.shell = true;
    };
    const answer = await send(TEXT);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "changed" });
    expect(answer.detail).toContain("shell mode");
    expect(pane.keys).not.toContain("Enter");
  });
});

describe("a held message waits for the box to leave shell mode", () => {
  const read = (over: Partial<Surface> = {}): Surface => ({ revision: 1, turn: "idle", modal: "none", composer: "empty", ...over });

  test("the poll keeps it held, and it goes once the box is a message box again", async () => {
    const { pane, clock, holds, send, at } = rig();
    pane.dialog = true;
    expect((await send(TEXT)).receipt?.outcome).toBe("held");
    pane.dialog = false;
    pane.shell = true;
    const tick = (): Promise<(SendAnswer | null)[]> => {
      clock.now += 12_000;
      return Promise.all(at.protocol.tickHolds("main", () => read(), () => pane.box, () => false, () => pane.shell));
    };
    for (let i = 0; i < 8; i++) expect(await tick()).toEqual([]);
    expect(holds.list()[0]).toMatchObject({ state: "held", cause: "draft_present", tries: 0 });
    expect(pane.asShell).toEqual([]);
    pane.shell = false;
    for (let i = 0; i < 6 && pane.asMessage.length === 0; i++) await tick();
    expect(pane.asMessage).toEqual([TEXT]);
    expect(pane.asShell).toEqual([]);
  });

  test("a release that meets the box in shell mode types nothing and goes back to its place", async () => {
    for (const mode of ["send", "replace"] as const) {
      const { pane, holds, send, at } = rig();
      pane.dialog = true;
      expect((await send(TEXT, { mode })).receipt?.outcome).toBe("held");
      pane.dialog = false;
      pane.shell = true;
      await at.protocol.releaseOnTurnEnd("main", "w2:p1");
      expect(pane.asShell).toEqual([]);
      expect(pane.asMessage).toEqual([]);
      expect(pane.typed).toEqual([]);
      expect(pane.shell).toBe(true);
      expect(holds.list()[0]?.state).toBe("held");
    }
  });
});

describe("the same words are submitted only in the mode the person knew", () => {
  test("a text left typed that turned into a shell line is not finished by the same send, also after a restart", async () => {
    for (const restarts of [false, true]) {
      const { pane, send, restart } = rig();
      pane.onType = (text) => {
        if (text === TEXT) pane.dialog = true;
      };
      expect((await send(TEXT)).receipt?.outcome).toBe("typed_not_submitted");
      pane.onType = null;
      pane.dialog = false;
      pane.shell = true;
      if (restarts) restart();
      const again = await send(TEXT);
      expect(again.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
      expect(again.draftText).toBe(`! ${TEXT}`);
      expect(pane.asShell).toEqual([]);
      // Still the person's own message once the mark is gone: the same send finishes it, as before.
      pane.shell = false;
      expect((await send(TEXT)).receipt?.outcome).toBe("sent");
      expect(pane.asMessage).toEqual([TEXT]);
    }
  });

  test("a Submit on a draft that turned into a shell line after the quote presses nothing", async () => {
    const { pane, send } = rig();
    pane.box = "ls -1 src";
    const offer = await send(TEXT);
    expect(offer.draftText).toBe("ls -1 src");
    pane.shell = true;
    const answer = await send("ls -1 src", { mode: "submit", rowsHash: offer.rowsHash });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface" });
    expect(pane.asShell).toEqual([]);
    expect(pane.box).toBe("ls -1 src");
    pane.shell = false;
    expect((await send("ls -1 src", { mode: "submit", rowsHash: offer.rowsHash })).receipt?.outcome).toBe("sent");
    expect(pane.asMessage).toEqual(["ls -1 src"]);
  });

  test("a Submit of a shell line that became a message presses nothing", async () => {
    const { pane, send } = rig();
    pane.shell = true;
    pane.box = "ls -1 src";
    const offer = await send(TEXT);
    pane.shell = false;
    expect((await send("! ls -1 src", { mode: "submit", rowsHash: offer.rowsHash })).receipt?.outcome).toBe("refused");
    expect(pane.asMessage).toEqual([]);
    pane.shell = true;
    expect((await send("! ls -1 src", { mode: "submit", rowsHash: offer.rowsHash })).receipt?.outcome).toBe("sent");
    expect(pane.asShell).toEqual(["ls -1 src"]);
  });

  test("Add to it and Replace on a line that turned into a shell line ask again over it", async () => {
    for (const mode of ["append", "replace"] as const) {
      const { pane, send } = rig();
      pane.box = "ls -1 src";
      const offer = await send(TEXT);
      pane.shell = true;
      const again = await send(TEXT, { mode, rowsHash: offer.rowsHash });
      expect(again.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
      expect(again.draftText).toBe("! ls -1 src");
      expect(pane.box).toBe("ls -1 src");
      expect(pane.asShell).toEqual([]);
    }
  });
});

describe("a text that starts with ! is the person's own shell command, as before", () => {
  test("it runs from a message box and from a box already in shell mode", async () => {
    for (const shell of [false, true]) {
      const { pane, send } = rig();
      pane.shell = shell;
      expect((await send("!git status --short", { mode: "command" })).receipt?.outcome).toBe("sent");
      expect(pane.asShell).toEqual([shell ? "!git status --short" : "git status --short"]);
      expect(pane.asMessage).toEqual([]);
    }
  });

  test("left typed, the same command is finished by the same send", async () => {
    const { pane, send } = rig();
    pane.onType = (text) => {
      if (text.startsWith("!")) pane.dialog = true;
    };
    expect((await send("!git status --short", { mode: "command" })).receipt?.outcome).toBe("typed_not_submitted");
    pane.onType = null;
    pane.dialog = false;
    expect((await send("!git status --short", { mode: "command" })).receipt?.outcome).toBe("sent");
    expect(pane.asShell).toEqual(["git status --short"]);
    expect(pane.typed.filter((text) => text !== PROBE_MARKER)).toEqual(["!git status --short"]);
  });
});

test("the mark is what the profile's prompt row shows in place of its glyph, never a ! of the draft", () => {
  const box = (...rows: string[]): string[] => ["\u25cf Ready.", "", "\u2500".repeat(80), ...rows, "\u2500".repeat(80), "  ? for shortcuts"];
  const claude = loadProfiles().get("claude")!.idle;
  const read = (rows: string[], idle = claude): boolean | null => shellMode(findInputFrame(splitLines(parseAnsi(rows.join("\n"))), idle));
  for (const [rows, want] of [
    [["! ls"], true],
    [["!"], true],
    [["! !ls"], true],
    [["!", "  ! note"], true],
    [["\u276f", "  ! note"], false],
    [["\u276f ! note"], false],
    [["\u276f note"], false],
  ] as const) {
    expect(read(box(...rows)), rows.join("|")).toBe(want);
  }
  expect(read(["no box here"])).toBeNull();
  // A harness whose prompt row has no glyph of its own shows a typed ! as text.
  const bare: typeof claude = { ...claude, frame: { ...claude.frame, prompt: { ...claude.frame.prompt, pattern: "^(?<draft>.*)$" } } };
  expect(read(box("! note"), bare)).toBe(false);
  expect(readFileSync(join(import.meta.dir, "shell-mode.ts"), "utf8")).not.toMatch(/claude|cursor/iu);
});
