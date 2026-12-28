// One end for a whole send (collie-9r3). A send met a slow profile lookup (3.8 s) and a slow Backspace write
// (3.5 s) on a loaded host, and each step's own bound grew by what it met: Enter went out 20.27 s after the tap,
// when the phone (20 s) and a crew lead (18 s) had both stopped waiting. No write may start after
// LATE_SEND_MAX_MS, whatever the steps add up to.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxOutcome } from "../mux/types.ts";
import { profileFor } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { KeyGate } from "./key-gate.ts";
import { LATE_SEND_MAX_MS, RowRing, SendProtocol, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const RULE = "\u2500".repeat(80);

/** What each part of a loaded host takes. */
interface Delays {
  readonly profile: number;
  readonly key: number;
  readonly text: number;
  /** How long after a Backspace the agent draws nothing. */
  readonly freeze: number;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-one-deadline-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

/** One send of `hello there` to an idle Claude Code box on a host with these delays; every write with the ms after the tap it started at. */
async function sendWith(delays: Delays) {
  const from = 1_000_000;
  const clock = { now: from };
  const now = (): number => clock.now;
  const writes: { readonly what: string; readonly at: number }[] = [];
  const submitted: string[] = [];
  let box = "";
  let frozenUntil = 0;
  let reads = 0;
  const waiting: string[] = [];
  const drain = (): void => {
    if (clock.now < frozenUntil) return;
    for (const item of waiting.splice(0)) {
      if (item === "<Backspace>") box = box.slice(0, -1);
      else if (item === "<Enter>") {
        submitted.push(box);
        box = "";
      } else box += item;
    }
  };
  const readGrid = (paneId: string): Promise<MuxOutcome<MuxGrid>> => {
    drain();
    const text = ["\u25cf Ready.", "", RULE, `\u276f\u00a0${box}`, RULE, "  ? for shortcuts"].join("\n");
    return Promise.resolve(muxOk({ paneId, text, truncated: false, revision: ++reads }));
  };
  const typeText = (_paneId: string, text: string): Promise<MuxAck> => {
    writes.push({ what: text, at: clock.now - from });
    clock.now += delays.text;
    waiting.push(text);
    return Promise.resolve(muxAck());
  };
  const writeKeys = (_paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    for (const key of keys) {
      writes.push({ what: key, at: clock.now - from });
      clock.now += delays.key;
      if (key === "Backspace") frozenUntil = clock.now + delays.freeze;
      waiting.push(`<${key}>`);
    }
    return Promise.resolve(muxAck());
  };
  const protocol = new SendProtocol({
    mux: { readGrid, typeText, pasteText: typeText },
    gate: new KeyGate({ writeKeys }, now),
    store: new RequestStore(join(dir, `sends-${String(++ids)}`), now),
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile: (harness: string) => {
      if (clock.now === from) clock.now += delays.profile;
      return Promise.resolve(profileFor(harness, "2.1.357", { log: () => undefined }));
    },
    generation: () => "gen-1",
    now,
    sleep: (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const answer: SendAnswer = await protocol.handle(
    { id: `00000000-0000-4000-8000-${String(ids).padStart(12, "0")}`, text: "hello there", mode: "send" },
    { session: "main", paneId: "w2:p1", harness: "claude" },
  );
  return { answer, writes, submitted, took: clock.now - from };
}

describe("one end for a whole send, whatever each step adds", () => {
  test("no write starts after it, and no delay makes the send go on past it", async () => {
    const late: string[] = [];
    for (const profile of [0, 3_800, 9_000]) {
      for (const key of [0, 1_500, 3_500]) {
        for (const text of [0, 3_000]) {
          for (const freeze of [0, 3_000, 6_500]) {
            const { writes, took } = await sendWith({ profile, key, text, freeze });
            const name = `profile ${String(profile)} key ${String(key)} text ${String(text)} freeze ${String(freeze)}`;
            for (const write of writes) if (write.at > LATE_SEND_MAX_MS) late.push(`${name}: ${write.what} at ${String(write.at)}`);
            // The last write may start just before the end, and no write can be called back.
            if (took > LATE_SEND_MAX_MS + Math.max(key, text)) late.push(`${name}: answered at ${String(took)}`);
          }
        }
      }
    }
    expect(late).toEqual([]);
  });

  test("a send cut by it never says sent, and never pressed Enter", async () => {
    const { answer, writes, submitted } = await sendWith({ profile: 9_000, key: 3_500, text: 3_000, freeze: 6_500 });
    expect(answer.receipt?.outcome).not.toBe("sent");
    expect(writes.map((write) => write.what)).not.toContain("Enter");
    expect(submitted).toEqual([]);
  });

  test("a send whose time was gone before the first key is refused, with nothing typed", async () => {
    const { answer, writes } = await sendWith({ profile: 17_000, key: 0, text: 0, freeze: 0 });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "bound", keys: [] });
    expect(writes).toEqual([]);
  });

  test("the delays that leave time still send once", async () => {
    for (const delays of [{ profile: 0, key: 0, text: 0, freeze: 0 }, { profile: 3_800, key: 1_500, text: 0, freeze: 0 }]) {
      const { answer, submitted } = await sendWith(delays);
      expect(answer.receipt?.outcome).toBe("sent");
      expect(submitted).toEqual(["hello there"]);
    }
  });
});
