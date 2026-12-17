// Codex review collie-a99gc-r1 (P1 above-prompt-notice.ts:81): the bridge's binding check on a tap of the
// glyph-less Heads up card's Learn more view (fixture claude--v2350-heads-up-no-glyph-learn-more-update-toast,
// 2026-12-17). The card was read over an empty box whose only text is Claude Code's faint suggestion; a
// tap must be refused when, by the bridge's fresh read, that same text stands in the box as a typed draft.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { claudeBuildBlocks } from "../web/src/lib/harness/claude/index.ts";
import type { MenuModel } from "../web/src/lib/harness/menu-model.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { HerdrMux } from "./mux/herdr/adapter.ts";
import type { HerdrClient, PaneRead } from "./mux/herdr/client.ts";
import { verifyPromptBinding } from "./prompt-binding.ts";
import { keysPane } from "./server.ts";
import { SurfaceShadow } from "./surface/shadow.ts";
import type { AgentView } from "./types.ts";

const FIXTURE = join(import.meta.dir, "..", "web", "src", "fixtures", "panes", "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt");
/** CODEX_R1_STARRED=1: the head drawn with its star (the upstream path), to run this on upstream v1.32.4. */
const STARRED = process.env.CODEX_R1_STARRED === "1";
const CAPTURE = readFileSync(FIXTURE, "utf8");
const RAW = STARRED ? starred(CAPTURE) : CAPTURE;

/** The capture with its head row's two leading spaces drawn as the star and one space, as the starred head reads. */
function starred(raw: string): string {
  const rows = raw.split("\n");
  const head = rows.findIndex((row) => row.startsWith("  ") && row.includes("Heads up \u00b7 "));
  expect(head).toBeGreaterThan(0);
  rows[head] = `\u2726 ${rows[head]!.slice(2)}`;
  return rows.join("\n");
}
const FAINT = "\u001b[2m";

/** The card the phone lifts off `raw`. */
function cardOf(raw: string): MenuModel {
  const cards = claudeBuildBlocks(splitLines(parseAnsi(raw))).flatMap((b) => (b.kind === "menu" ? [b.menu] : []));
  expect(cards.length).toBe(1);
  return cards[0]!;
}

/** The capture with the box's faint suggestion drawn as typed text: the same words, no faint attribute. */
function typedDraft(raw: string): string {
  const rows = raw.split("\n");
  const box = rows.findLastIndex((row) => row.includes("\u276f") && row.includes(FAINT));
  expect(box).toBeGreaterThan(0);
  rows[box] = rows[box]!.replace(FAINT, "");
  return rows.join("\n");
}

describe("the notice card's binding (codex collie-a99gc-r1, above-prompt-notice.ts:81)", () => {
  test("control: the unchanged read accepts the card's binding", () => {
    const card = cardOf(RAW);
    expect(verifyPromptBinding(RAW, card.signature, card.styledSignature).ok).toBe(true);
  });

  test("the faint suggestion turned into a typed draft with the same words refuses the binding", () => {
    const card = cardOf(RAW);
    const fresh = typedDraft(RAW);
    expect(verifyPromptBinding(fresh, card.signature, card.styledSignature).ok).toBe(false);
  });
});

// Codex review collie-a99gc-r2 (P1 above-prompt-notice.ts:49): the permission hook's event can reach the
// bridge before the pane repaints. The rows still match the card then, and only the folded Surface knows.
describe("the notice card's key against the pane's folded Surface (codex collie-a99gc-r2)", () => {
  const PANE = "w1:p1";
  const PANES = join(import.meta.dir, "..", "web", "src", "fixtures", "panes");
  const OFFER = readFileSync(join(PANES, "claude--v2340-heads-up-no-glyph--w234.txt"), "utf8");
  /** The follow-up whose head row holds its keys too: the card's region starts and ends its notice on one row. */
  const ONE_ROW = readFileSync(join(PANES, "claude--v2304-heads-up-dismissed--w135.txt"), "utf8");
  const PERMISSION = readFileSync(join(PANES, "claude-lab--permission-bash--w82.txt"), "utf8");

  interface TapBody {
    keys: string[];
    expected_prompt?: string;
    expected_styled?: string | undefined;
  }

  class FakePane {
    text = "";
    readonly sent: string[][] = [];
    readPane(paneId: string): Promise<PaneRead> {
      return Promise.resolve({ pane_id: paneId, text: this.text, truncated: false, revision: 1 });
    }
    sendPaneKeys(_paneId: string, keys: string[]): Promise<void> {
      this.sent.push(keys);
      return Promise.resolve();
    }
  }

  function asMux(fake: Partial<HerdrClient>): HerdrMux {
    // SAFETY: keysPane and the shadow reach only readPane and sendPaneKeys, both implemented by FakePane.
    return new HerdrMux(fake as HerdrClient, () => []);
  }

  /** A pane whose Surface the shadow folds, on a clock the test moves. */
  async function rig(text: string) {
    const client = new FakePane();
    client.text = text;
    const mux = asMux(client);
    let clock = 1_000_000;
    const shadow = new SurfaceShadow({ mux, pollMs: 1_000, log: () => undefined, now: () => clock, version: async () => "2.1.340", schedule: () => () => undefined });
    const agent: AgentView = { paneId: PANE, workspaceId: "w1", workspaceLabel: "one", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", status: "idle", cwd: "/x", focused: false };
    await shadow.observe([agent]);
    const tap = async (body: TapBody) => {
      const req = new Request("http://localhost/api/pane/w1%3Ap1/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return keysPane(mux, loadConfig({}), PANE, req, new AuditLog(() => undefined), "phone", "default", undefined, shadow);
    };
    return { client, shadow, tap, observe: () => shadow.observe([agent]), tick: (ms: number) => (clock += ms), at: () => clock };
  }

  const cardTap = (raw: string) => {
    const card = cardOf(raw);
    return { keys: ["1"], expected_prompt: card.signature, expected_styled: card.styledSignature };
  };

  for (const [name, raw] of [["the offer", OFFER], ["the Learn more view", CAPTURE], ["a notice of one row", ONE_ROW]] as const) {
    test(`control: with no event, a tap on ${name} sends its key`, async () => {
      const r = await rig(raw);
      expect((await r.tap(cardTap(raw))).status).toBe(200);
      expect(r.client.sent).toEqual([["1"]]);
    });

    test(`a permission event before the repaint refuses the key of ${name}`, async () => {
      const r = await rig(raw);
      r.tick(50);
      expect(r.shadow.edge(PANE, "dialog", r.at())).toBe(true);
      const refused = await r.tap(cardTap(raw));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ ok: false, code: "prompt_changed", reason: "dialog_open" });
      r.tick(50);
      await r.observe();
      expect((await r.tap(cardTap(raw))).status).toBe(409);
      expect(r.client.sent).toEqual([]);
    });
  }

  test("a permission event on a read already older than two polls refuses the key too", async () => {
    const r = await rig(OFFER);
    r.tick(5_000);
    r.shadow.edge(PANE, "dialog", r.at());
    expect((await r.tap(cardTap(OFFER))).status).toBe(409);
    expect(r.client.sent).toEqual([]);
  });

  test("a tool event is no dialog: the card's key still goes, on a fresh read and on an old one", async () => {
    const r = await rig(OFFER);
    for (const ms of [50, 5_000]) {
      r.tick(ms);
      r.shadow.edge(PANE, "tool", r.at());
      expect((await r.tap(cardTap(OFFER))).status).toBe(200);
    }
    expect(r.client.sent).toEqual([["1"], ["1"]]);
  });

  test("the event holds back only the card: a person's unbound key and a dialog's own key still go", async () => {
    const r = await rig(OFFER);
    r.shadow.edge(PANE, "dialog", r.at());
    expect((await r.tap({ keys: ["Escape"] })).status).toBe(200);
    r.client.text = PERMISSION;
    await r.observe();
    const rows = splitLines(parseAnsi(PERMISSION)).map((line) => line.segments.map((run) => run.text).join("")).filter((row) => row.trim().length > 0);
    expect((await r.tap({ keys: ["1"], expected_prompt: rows.slice(-8).join("\n") })).status).toBe(200);
    expect(r.client.sent).toEqual([["Escape"], ["1"]]);
  });
});
