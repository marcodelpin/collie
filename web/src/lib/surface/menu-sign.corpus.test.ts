import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { agentOf, fixtureRows, idleFor, loadLabels, readScreen } from "../../test/surface-corpus";
import { noticeOver } from "./cues";
import { findInputFrame, rowText } from "./frame";
import { ANCHOR_ROWS, menuSign, type MenuBox } from "./menu-sign";
import { noticeCueRows } from "./notice";

// M102 spec 12, decision 4: the generic menu sign, run over every dialog fixture and every idle fixture
// of every harness. Two readings:
//  - as the bridge applies it (bridge/surface/protocol.ts `menuBoxOf`): a box the profile found counts
//    while the reader saw no dialog (modal none, or a weak cue), and its rows, a notice the profile names
//    over it and the named footer rows under it are left out;
//  - profile-free, with no box at all: the reading on a screen whose box the reader did not find, and
//    the one every unreadable read gets.
// The target: at least 98 % of dialog fixtures, at most 1 % of idle fixtures, every miss listed.

interface Case {
  readonly name: string;
  readonly state: string;
  readonly texts: string[];
  readonly box: MenuBox | null;
  /** A sign-in field (`secret`): idle by its label, with an `Esc to cancel` of its own under it. */
  readonly field: boolean;
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const [name, label] of Object.entries(loadLabels().fixtures)) {
    if (label.state !== "dialog" && label.state !== "idle") continue;
    const rows = fixtureRows(name);
    const texts = rows.map(rowText);
    const idle = idleFor(label.harness);
    const frame = idle === null ? null : findInputFrame(rows, idle);
    const { modal } = readScreen(rows, agentOf(label.harness), idle).surface;
    let box: MenuBox | null = null;
    if (frame !== null && (modal === "none" || modal === "unknown")) {
      const skip = new Set<number>();
      for (let i = frame.interior.first; i <= frame.interior.last; i++) skip.add(i);
      // The rows the bridge's menuBoxOf leaves out for a notice: noticeCueRows, the key row (and a gap
      // toast) alone under a `keyRow` head, never the whole span (codex collie-a99gc-r1, P3).
      const notice = noticeOver(texts, frame, idle);
      if (notice !== null) {
        const span = noticeCueRows(notice);
        for (let i = span.first; i <= span.last; i++) skip.add(i);
      }
      for (const hit of frame.volatile.named) skip.add(hit.row);
      box = { top: frame.top, skip };
    }
    out.push({ name, state: label.state, texts, box, field: frame?.secret !== undefined });
  }
  return out;
}

/** The key row of the notice the profile reads over the fixture's box, or null where it reads none. */
function noticeKeyRowOf(c: Case): number | null {
  const label = loadLabels().fixtures[c.name];
  if (label === undefined) return null;
  const rows = fixtureRows(c.name);
  const idle = idleFor(label.harness);
  const frame = idle === null ? null : findInputFrame(rows, idle);
  if (idle === null || frame === null) return null;
  return noticeOver(c.texts, frame, idle)?.last ?? null;
}

const ALL = cases();
const DIALOGS = ALL.filter((c) => c.state === "dialog");
const IDLES = ALL.filter((c) => c.state === "idle");
/**
 * The idle screens the two profile-free rates count: those with no sign-in field. A field's own footer
 * names Escape, so the sign fires there by design, and each new login capture would move the rate and
 * say nothing about the sign (issue 961 added seven).
 */
const BOX_IDLES = IDLES.filter((c) => !c.field);

/**
 * The idle fixtures the sign fires on as the bridge applies it. All are Claude Code's agents panel
 * under the box with the panel focused ("↑/↓ to select"): the arrow keys and Enter act on the panel's
 * list there, so the sign is right to read a menu, though the label says idle. The list is the guard;
 * the rate below was 1 % with the first two and is 2 % since 2.1.333's two (issue 885).
 */
const IDLE_HITS = [
  "claude--v2301-lab-agents-panel-focused.txt",
  "claude--v2322-macos-agents-panel-focused--w80.txt",
  // 2.1.333's focused panel (`❯ ● main`), on the rule and under the blank row of issue 885.
  "claude--v2-1-333-agents-panel-focused--w120.txt",
  "claude--v2-1-333-agents-panel-statusline-gap-focused--w120.txt",
];

/**
 * The dialog fixtures the sign misses as the bridge applies it. None since 2026-12-01: Claude Code's agents
 * screen at 40 columns, whose one hint under its own box ("enter to return") names no menu verb, was the one;
 * the Surface now reads a box with the profile's `otherScreens` row under it as unreadable.
 */
const DIALOG_MISSES: string[] = [];

/**
 * The idle fixtures whose profile-free sign lands exactly on the key row of the notice the profile reads
 * over the box (collie-l55, 2026-12-17): three Heads up offers, seven survey rows (two on a narrow pane, ADR 0210), a verbose notice and
 * three glyph-less Heads up captures. Pinned by name, as IDLE_HITS is.
 */
const NOTICE_KEY_ROW_HITS = [
  "claude--v2303-titled-edge-survey--w160.txt",
  "claude--v2304-heads-up-dismissed--w135.txt",
  "claude--v2304-heads-up-explained--w135.txt",
  "claude--v2304-heads-up-explained--w65.txt",
  "claude--v2306-transcript-survey--w153.txt",
  "claude--v2317-survey-context-row--w160.txt",
  "claude--v2317-survey-context-row-plain--w160.txt",
  "claude--v2317-verbose-tokens-notice-idle--w154.txt",
  "claude--v2340-heads-up-no-glyph--w234.txt",
  "claude--v2350-heads-up-no-glyph-learn-more-update-toast--w234.txt",
  "claude--v2350-heads-up-no-glyph-update-toast--w234.txt",
  "claude--v2332-survey-cut-gap-row--w54.txt",
  "claude--v2353-transcript-survey-wrapped-head--w69.txt",
  "claude-lab--survey-rating-above-box--w82.txt",
];

describe("the generic menu sign over the fixture corpus", () => {
  it("has both sets to read", () => {
    expect(DIALOGS.length).toBeGreaterThan(700);
    expect(IDLES.length).toBeGreaterThan(200);
  });

  it("as the bridge applies it: fires on at least 98 % of dialog fixtures, and misses only the listed ones", () => {
    const misses = DIALOGS.filter((c) => menuSign(c.texts, c.box) === null).map((c) => c.name);
    expect(misses.toSorted()).toEqual(DIALOG_MISSES.toSorted());
    expect(1 - misses.length / DIALOGS.length).toBeGreaterThanOrEqual(0.98);
  });

  it("as the bridge applies it: fires on at most 2 % of idle fixtures, only the listed ones", () => {
    const hits = IDLES.filter((c) => menuSign(c.texts, c.box) !== null).map((c) => c.name);
    expect(hits.toSorted()).toEqual(IDLE_HITS.toSorted());
    expect(hits.length / IDLES.length).toBeLessThanOrEqual(0.02);
  });

  it("profile-free (no box): fires on every dialog fixture", () => {
    expect(DIALOGS.filter((c) => menuSign(c.texts, null) === null).map((c) => c.name)).toEqual([]);
  });

  it("profile-free (no box): the false rate on idle screens stays where it was measured (23 of 231 on 2026-12-23, notice rows apart)", () => {
    // With no box to set the person's text and the transcript apart, a list in the agent's answer, a
    // notice's digit row and a login screen's "Esc to cancel" read as a menu. That costs the person a
    // press on the key pad on a screen whose box the reader did not find, never a wrong key.
    // A notice's digit row is counted apart (collie-l55, 2026-12-17): where the profile reads a notice over
    // the box, the sign landing on that notice's own key row is the documented cost above, and each new
    // Heads up fixture adds one. Those hits must sit exactly on the key row; every other hit is held to the
    // rate the rest of the corpus measured once the notice rows were set apart.
    // Codex collie-a99gc-r1 (P2, P3): the exempt hits are pinned by name (NOTICE_KEY_ROW_HITS), so a reader
    // change that stops reading one of them as a notice fails here instead of shrinking a count, and the
    // rate is taken over the idle fixtures that are not exempt, so new notice captures never dilute it.
    // Measured 2026-12-23 on that denominator, screens with a sign-in field left out too (BOX_IDLES):
    // 23 of 231 (0.0996); the bound 0.1 lets no 24th hit in.
    const hits = BOX_IDLES.flatMap((c) => {
      const sign = menuSign(c.texts, null);
      return sign === null ? [] : [{ c, sign }];
    });
    const onNoticeKeyRow = hits.filter(({ c, sign }) => noticeKeyRowOf(c) === sign.row).map(({ c }) => c.name);
    expect(onNoticeKeyRow.toSorted()).toEqual(NOTICE_KEY_ROW_HITS.toSorted());
    const rest = BOX_IDLES.filter((c) => !NOTICE_KEY_ROW_HITS.includes(c.name));
    const other = hits.filter(({ c }) => !NOTICE_KEY_ROW_HITS.includes(c.name)).length;
    expect(other / rest.length).toBeLessThanOrEqual(0.1);
  });
});

/** Hand-written shell screens (`fixtures/shell-screens/`): old output above a prompt, a REPL, a pager, a running program. */
const SHELL_DIR = join(import.meta.dirname, "..", "..", "fixtures", "shell-screens");
const SHELLS = readdirSync(SHELL_DIR).map((file) => ({ name: file, texts: readFileSync(join(SHELL_DIR, file), "utf8").replace(/\n$/u, "").split("\n") }));
const ANCHORED = { anchor: ANCHOR_ROWS };

/** The dialog fixtures the anchored reading misses, measured 2026-12-30: an agent draws more than K rows that are no menu part under them (a palette or a picker over a tall status). On the blind road each of them shows a profile's rows, which reads the whole window. */
const ANCHORED_DIALOG_MISSES = [
  "oc--agents-picker.txt",
  "oc--command-palette-query.txt",
  "oc--command-palette.txt",
  "oc--update-available.txt",
  "oc--v226-command-palette.txt",
  "oc--v226-models-picker.txt",
  // omp 19's Ask form of several questions (issue 866): its options sit above the folded questions and
  // the Submit row, out of the tail the reading anchors on. Under the omp profile they never read free.
  "omp--v19-1-1-ask-multi--w89.txt",
  "omp--v19-2-0-ask-multi--w89.txt",
  // pi-open-tui's /open-tui settings overlay (issue 957): the overlay's hint and pointer rows sit
  // above the still-visible framed editor, past the tail anchor. Under the pi profile, overlayRows
  // marks it unreadable and it never reads free.
  "pi--v1100-opentui-settings-overlay--w120.txt",
];

/** The one shell screen the anchored reading fires on: a dev server's key list ("press r + enter to restart") that waits for a key. */
const ANCHORED_SHELL_HITS = ["npm-run-dev-help.txt"];

/** The notices whose key row stands more than K rows over the tail: the anchored reading does not reach them. */
const ANCHORED_NOTICE_PAST = new Set(["claude--v2303-titled-edge-survey--w160.txt", "claude--v2353-transcript-survey-wrapped-head--w69.txt"]);

describe("the anchored reading (the blind road on a program or an unknown foreground)", () => {
  it("has at least 40 shell screens to read", () => {
    expect(SHELLS.length).toBeGreaterThanOrEqual(40);
  });

  it("fires on at least 98 % of dialog fixtures with no box, and misses only the listed ones", () => {
    const misses = DIALOGS.filter((c) => menuSign(c.texts, null, ANCHORED) === null).map((c) => c.name);
    expect(misses.toSorted()).toEqual(ANCHORED_DIALOG_MISSES.toSorted());
    expect(1 - misses.length / DIALOGS.length).toBeGreaterThanOrEqual(0.98);
  });

  it("fires on at most 5 % of the shell screens, only the listed ones", () => {
    const hits = SHELLS.filter((c) => menuSign(c.texts, null, ANCHORED) !== null).map((c) => c.name);
    expect(hits.toSorted()).toEqual(ANCHORED_SHELL_HITS.toSorted());
    expect(hits.length / SHELLS.length).toBeLessThanOrEqual(0.05);
  });

  it("the false rate on idle screens with no box stays where it was measured (20 of 233 on 2027-01-01, notice rows apart)", () => {
    // An idle agent's answer list sits a few rows over its box and status, as a dialog's options do: with
    // no box, K cannot tell the two apart. Kept for the dialog rate, which comes first.
    // K 5 reaches the key row of a notice over the box too, so those hits are pinned by name, as the
    // profile-free rate above does, and the rate is taken over the other idle screens: 20 of 233 (0.0858).
    // The bound 0.088 lets no 21st hit in.
    const hits = BOX_IDLES.flatMap((c) => {
      const sign = menuSign(c.texts, null, ANCHORED);
      return sign === null ? [] : [{ c, sign }];
    });
    const onNoticeKeyRow = hits.filter(({ c, sign }) => noticeKeyRowOf(c) === sign.row).map(({ c }) => c.name);
    expect(onNoticeKeyRow.toSorted()).toEqual(NOTICE_KEY_ROW_HITS.filter((name) => !ANCHORED_NOTICE_PAST.has(name)).toSorted());
    const rest = BOX_IDLES.filter((c) => !NOTICE_KEY_ROW_HITS.includes(c.name));
    const other = hits.filter(({ c }) => !NOTICE_KEY_ROW_HITS.includes(c.name)).length;
    expect(other / rest.length).toBeLessThanOrEqual(0.088);
  });

  it("leaves a found box's reading as it was", () => {
    for (const c of ALL.filter((one) => one.box !== null)) expect(menuSign(c.texts, c.box, ANCHORED)).toEqual(menuSign(c.texts, c.box));
  });

  it("reads old output above a prompt as no menu, and a live question at the bottom as one", () => {
    expect(menuSign(["$ cat -n list.txt", "     1  alpha", "     2  beta", "     3  gamma", "$ "], null, ANCHORED)).toBeNull();
    expect(menuSign(["$ sudo apt upgrade", "Do you want to continue? [Y/n] y", "Setting up curl ...", "$ "], null, ANCHORED)).toBeNull();
    expect(menuSign(["$ sudo apt upgrade", "4 upgraded, 0 newly installed.", "Do you want to continue? [Y/n] "], null, ANCHORED)).toEqual({ kind: "yes-no", row: 2 });
    expect(menuSign(["1) dev", "2) staging", "3) production", "#? "], null, ANCHORED)).toEqual({ kind: "numbered", row: 0 });
  });
});
