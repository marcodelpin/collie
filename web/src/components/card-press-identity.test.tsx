import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines, type MenuBlock as MenuBlockModel, type PromptModel } from "@/lib/blocks";
import { detectPromptSelect } from "@/lib/harness/claude/prompt-select";
import { promptDialogKey } from "@/lib/harness/prompt-model";
import { readerBlocks } from "@/lib/surface/lift";
import { holdHash, type HoldNote } from "@/lib/surface/hold";
import { stripSgr } from "@/lib/surface/plain";
import { HOLD_TAP_GUARD_MS, HookHoldCard } from "./hook-hold-card";
import { MenuBlock } from "./menu-block";
import { MultiSelectBlock } from "./multi-select-block";
import { PreviewSelectBlock } from "./preview-select-block";
import { PromptSelectBlock } from "./prompt-select-block";
import { WizardBlock } from "./wizard-block";

// A press begun on one dialog never ends on another (collie-tq9). A poll can redraw the card between
// the press and the release: another permission with the same `1. Yes` row. Were the button reused by
// row index, the release would fire the NEW card's handler and answer a request the person never read.
// So each card keys its option buttons by the dialog they answer: a new dialog is new buttons, the
// press and the release land on two elements, and no click fires. The key reads what the commit
// comparison reads (every label and description, the dialog's rows with the pointer in them), so a
// press across a pointer move fires nothing either, and the next tap answers. A ticking row the commit
// comparison holds still keeps the key, and the buttons with it.

// covers: web/src/components/wizard-stepper.tsx
// covers: web/src/lib/harness/wizard-model.ts
// covers: web/src/lib/harness/multi-select-model.ts
// covers: web/src/lib/harness/preview-model.ts

const PANES_DIR = join(import.meta.dirname, "..", "fixtures", "panes");
const PERM_A_TEXT = stripSgr(readFileSync(join(PANES_DIR, "claude--permission-bash.txt"), "utf8"));
const PERM_B_TEXT = PERM_A_TEXT.replaceAll("fixture-fifo", "sample-pipe");

function modelOf(text: string): PromptModel {
  const model = detectPromptSelect(splitLines(parseAnsi(text)));
  if (!model) throw new Error("the fixture detects no prompt");
  return model;
}

const PERM_A = modelOf(PERM_A_TEXT);
const PERM_B = modelOf(PERM_B_TEXT);
/** Permission A with another command in its subject only: every row from the question down reads the same. */
const PERM_A_OTHER_SUBJECT = modelOf(PERM_A_TEXT.replace("   mkfifo fixture-fifo", "   mkfifo sample-pipe"));
/** The same permission as A with the pointer on `3. No`: the same dialog, redrawn. */
const PERM_A_MOVED = modelOf(PERM_A_TEXT.replace(" \u276f 1. Yes", "   1. Yes").replace("   3. No", " \u276f 3. No"));

const yesButton = (): HTMLElement => screen.getAllByRole("button", { name: /^(1\s*)?Yes$/ }).at(-1)!;

/** The prompt card a harness's reader lifts from a screen. */
function promptOf(text: string, harness: string): PromptModel {
  const block = readerBlocks(splitLines(parseAnsi(text)), harness).find((b) => b.kind === "prompt-select");
  if (block?.kind !== "prompt-select") throw new Error("the fixture lifts no prompt card");
  return block.prompt;
}

/** A Codex question, and the same question with row 1 redrawn under another label. */
const FRUIT_TEXT = stripSgr(readFileSync(join(PANES_DIR, "codex--ask-fruit.txt"), "utf8"));
const FRUIT = promptOf(FRUIT_TEXT, "codex");
const FRUIT_ORANGE = promptOf(FRUIT_TEXT.replace("1. Apple (Recommended)  Choose", "1. Orange (Recommended)  Choose"), "codex");
const firstFruit = (): HTMLElement => screen.getByRole("button", { name: /(Apple|Orange) \(Recommended\)/ });

/** A plan whose rows reach above it, and the same plan with a spinner row above it on two ticks. */
const PLAN_TEXT = stripSgr(readFileSync(join(PANES_DIR, "claude-lab--plan-approval--w82.txt"), "utf8"));
const PLAN_TICK_AT = PLAN_TEXT.lastIndexOf("Kept model as Sonnet 5") + "Kept model as Sonnet 5".length;
const planTicking = (seconds: string): PromptModel =>
  modelOf(`${PLAN_TEXT.slice(0, PLAN_TICK_AT)}\r\n\u273b Churning for ${seconds}s${PLAN_TEXT.slice(PLAN_TICK_AT)}`);

describe("PromptSelectBlock: a press across a redraw (collie-tq9)", () => {
  it("the fixtures: B is another command with the same Yes and No rows, and the moved pointer is the same dialog on another row", () => {
    expect([PERM_A.options[0]!.label, PERM_A.options[2]!.label]).toEqual(["Yes", "No"]);
    expect([PERM_B.options[0]!.label, PERM_B.options[2]!.label]).toEqual(["Yes", "No"]);
    expect(PERM_A.signature).not.toBe(PERM_B.signature);
    expect(PERM_A_MOVED.signature).not.toBe(PERM_A.signature);
    expect(PERM_A_MOVED.coreSignature).toBe(PERM_A.coreSignature);
  });

  it("press Yes on permission A, the card redraws as permission B, release: nothing is answered", async () => {
    const onAction = vi.fn(() => true);
    const user = userEvent.setup();
    const { rerender } = render(<PromptSelectBlock prompt={PERM_A} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: yesButton() });
    act(() => rerender(<PromptSelectBlock prompt={PERM_B} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: yesButton() });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("press Yes on permission A, the card redraws with another command and the same rows from the question down, release: nothing is answered", async () => {
    expect(PERM_A_OTHER_SUBJECT.coreSignature).toBe(PERM_A.coreSignature);
    const onAction = vi.fn(() => true);
    const user = userEvent.setup();
    const { rerender } = render(<PromptSelectBlock prompt={PERM_A} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: yesButton() });
    act(() => rerender(<PromptSelectBlock prompt={PERM_A_OTHER_SUBJECT} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: yesButton() });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("press Yes on permission A, the same dialog redraws with the pointer moved, release: nothing fires, the next tap answers Yes", async () => {
    const onAction = vi.fn(() => true);
    const user = userEvent.setup();
    const { rerender } = render(<PromptSelectBlock prompt={PERM_A} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: yesButton() });
    act(() => rerender(<PromptSelectBlock prompt={PERM_A_MOVED} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: yesButton() });
    expect(onAction).not.toHaveBeenCalled();
    await user.click(yesButton());
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith({ kind: "option", option: PERM_A_MOVED.options[0] });
  });

  it("press Apple (Recommended) on a Codex question, row 1 redraws as Orange (Recommended), release: nothing is answered", async () => {
    expect(FRUIT_ORANGE.options[0]!.label).toBe("Orange (Recommended)");
    const onAction = vi.fn(() => true);
    const user = userEvent.setup();
    const { rerender } = render(<PromptSelectBlock prompt={FRUIT} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: firstFruit() });
    act(() => rerender(<PromptSelectBlock prompt={FRUIT_ORANGE} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: firstFruit() });
    expect(onAction).not.toHaveBeenCalled();
  });
});

const NOTE_A: HoldNote = {
  askId: "ask-0a",
  state: "held",
  tool: "Bash",
  input: "touch sub-one.txt",
  agent: true,
  options: ["Yes", "No"],
  hash: holdHash("Bash", "touch sub-one.txt", ["Yes", "No"]),
  adopted: false,
  since: 1,
};
const NOTE_B: HoldNote = { ...NOTE_A, askId: "ask-0b", input: "touch sub-two.txt", hash: holdHash("Bash", "touch sub-two.txt", ["Yes", "No"]) };

describe("HookHoldCard: a press across a new request (collie-tq9)", () => {
  it("press Yes on request A, request B shows for longer than the tap guard, release: nothing is answered", async () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const user = userEvent.setup();
    const { rerender } = render(<HookHoldCard note={NOTE_A} onAnswer={onAnswer} />);
    now += HOLD_TAP_GUARD_MS;
    await user.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("button", { name: /Yes/ }) });
    act(() => rerender(<HookHoldCard note={NOTE_B} onAnswer={onAnswer} />));
    now += HOLD_TAP_GUARD_MS + 100;
    await user.pointer({ keys: "[/MouseLeft]", target: screen.getByRole("button", { name: /Yes/ }) });
    expect(onAnswer).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("press Yes on request A, the same request redraws, release: Yes on A is answered", async () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const user = userEvent.setup();
    const { rerender } = render(<HookHoldCard note={NOTE_A} onAnswer={onAnswer} />);
    now += HOLD_TAP_GUARD_MS;
    await user.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("button", { name: /Yes/ }) });
    act(() => rerender(<HookHoldCard note={{ ...NOTE_A }} onAnswer={onAnswer} />));
    await user.pointer({ keys: "[/MouseLeft]", target: screen.getByRole("button", { name: /Yes/ }) });
    expect(onAnswer).toHaveBeenCalledWith(0);
    vi.restoreAllMocks();
  });
});

describe("promptDialogKey: the key reads what the commit comparison reads (collie-tq9)", () => {
  it("a spinner row above a plan ticks: the rows differ, the key holds", () => {
    const [before, after] = [planTicking("4"), planTicking("9")];
    expect(before.signature).toContain("Churning for 4s");
    expect(after.signature).toContain("Churning for 9s");
    expect(promptDialogKey(before)).toBe(promptDialogKey(after));
  });

  it("a label, a description and a moved pointer each give another key", () => {
    const described = promptOf(FRUIT_TEXT.replace("Choose a crisp, sweet apple.", "Choose the whole basket.    "), "codex");
    expect(new Set([FRUIT, FRUIT_ORANGE, described].map(promptDialogKey)).size).toBe(3);
    expect(promptDialogKey(PERM_A_MOVED)).not.toBe(promptDialogKey(PERM_A));
  });

  it("the labels and descriptions count on their own, not only through the rows that print them", () => {
    const [apple, ...rest] = FRUIT.options;
    const relabelled: PromptModel = { ...FRUIT, options: [{ ...apple!, label: "Orange (Recommended)" }, ...rest] };
    const redescribed: PromptModel = { ...FRUIT, options: [{ ...apple!, description: "Choose the whole basket." }, ...rest] };
    expect(relabelled.signature).toBe(FRUIT.signature);
    expect(new Set([FRUIT, relabelled, redescribed].map(promptDialogKey)).size).toBe(3);
  });
});

/** agy's alert for a subagent's call, and the same alert redrawn for another call. */
const ALERT_TEXT = stripSgr(readFileSync(join(import.meta.dirname, "..", "lib", "harness", "agy", "fixtures", "agy--v1526-subagent-approval--w120.txt"), "utf8"));
function menuOf(text: string): MenuBlockModel {
  const block = readerBlocks(splitLines(parseAnsi(text)), "agy").find((b) => b.kind === "menu");
  if (block?.kind !== "menu") throw new Error("the fixture lifts no menu card");
  return block;
}

describe("MenuBlock: a press across a redraw (collie-tq9)", () => {
  it("press Approve on Bash(ls /tmp), the alert redraws for Bash(ls /opt), release: nothing is answered", async () => {
    const [tmp, opt] = [menuOf(ALERT_TEXT), menuOf(ALERT_TEXT.replace("Bash(ls /tmp)", "Bash(ls /opt)"))];
    expect(tmp.menu.signature).not.toBe(opt.menu.signature);
    const onAction = vi.fn();
    const user = userEvent.setup();
    const approve = (): HTMLElement => screen.getByRole("button", { name: /Approve/ });
    const { rerender } = render(<MenuBlock menu={tmp.menu} lines={tmp.lines} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: approve() });
    act(() => rerender(<MenuBlock menu={opt.menu} lines={opt.lines} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: approve() });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("press Approve, the same alert redraws, release: Approve is answered", async () => {
    const tmp = menuOf(ALERT_TEXT);
    const onAction = vi.fn();
    const user = userEvent.setup();
    const approve = (): HTMLElement => screen.getByRole("button", { name: /Approve/ });
    const { rerender } = render(<MenuBlock menu={tmp.menu} lines={tmp.lines} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: approve() });
    act(() => rerender(<MenuBlock menu={menuOf(ALERT_TEXT).menu} lines={tmp.lines} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: approve() });
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

/** The first card of one kind that Claude's reader lifts from a capture. */
function cardOf<K extends "wizard" | "multi-select" | "preview-select">(text: string, kind: K): Extract<ReturnType<typeof readerBlocks>[number], { kind: K }> {
  const block = readerBlocks(splitLines(parseAnsi(text)), "claude").find((b) => b.kind === kind);
  if (block === undefined) throw new Error(`the fixture lifts no ${kind} card`);
  // SAFETY: the find above matched this kind.
  return block as Extract<ReturnType<typeof readerBlocks>[number], { kind: K }>;
}
const golden = (name: string): string => readFileSync(join(PANES_DIR, "..", "ask-several-golden", name), "utf8");
const pane = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");

/** Press `target()` on the first card, draw the second, release where the finger is: the button there now. */
async function pressAcross(first: ReactElement, second: ReactElement, target: () => HTMLElement): Promise<void> {
  const user = userEvent.setup();
  const { rerender } = render(first);
  await user.pointer({ keys: "[MouseLeft>]", target: target() });
  act(() => rerender(second));
  await user.pointer({ keys: "[/MouseLeft]", target: target() });
}
/** Row 1 of the answers: the button after the stepper's two chevrons. */
const firstOption = (): HTMLElement => screen.getAllByRole("button")[2]!;
const nextStep = (): HTMLElement => screen.getByRole("button", { name: "Next step" });

describe("the cards of a form with several questions: a press across a redraw (collie-9r3 F8)", () => {
  const pairs: [string, string, string][] = [
    ["Staging, then Production under one header", golden("C-same-header-staging.ansi"), golden("C-same-header-production.ansi")],
    ["question 1, then question 2", pane("claude--v2-1-353-ask-several-live-q1-first--w120.txt"), pane("claude--v2-1-353-ask-several-live-q2-after-digit--w120.txt")],
  ];

  it.each(pairs)("%s: a press on option 1 or on Next begun on the first answers nothing", async (_name, a, b) => {
    const [one, two] = [cardOf(a, "wizard").wizard, cardOf(b, "wizard").wizard];
    for (const target of [firstOption, nextStep]) {
      const onAction = vi.fn();
      await pressAcross(<WizardBlock wizard={one} onAction={onAction} />, <WizardBlock wizard={two} onAction={onAction} />, target);
      expect(onAction).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("the same question redraws: the tap answers it", async () => {
    const text = pairs[1]![1];
    const onAction = vi.fn();
    await pressAcross(<WizardBlock wizard={cardOf(text, "wizard").wizard} onAction={onAction} />, <WizardBlock wizard={cardOf(text, "wizard").wizard} onAction={onAction} />, firstOption);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a multi-select question gives way to another one with a row 1 of its own: nothing is ticked; a tick redrawn keeps the tap", async () => {
    const { multi } = cardOf(pane("claude--wizard-multiselect-q1.txt"), "multi-select");
    if (multi.phase !== "checkbox") throw new Error("the fixture is no checkbox screen");
    const other = { ...multi, signature: `${multi.signature}\nanother question` };
    const ticked = { ...multi, options: multi.options.map((o, i) => (i === 1 ? { ...o, checked: !o.checked } : o)) };
    const rowOne = (): HTMLElement => screen.getAllByRole("checkbox")[0]!;
    const onAction = vi.fn();
    await pressAcross(<MultiSelectBlock multi={multi} onAction={onAction} />, <MultiSelectBlock multi={other} onAction={onAction} />, rowOne);
    expect(onAction).not.toHaveBeenCalled();
    cleanup();
    await pressAcross(<MultiSelectBlock multi={multi} onAction={onAction} />, <MultiSelectBlock multi={ticked} onAction={onAction} />, rowOne);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a question with a preview gives way to another one: nothing is answered; the pointer moved keeps the tap", async () => {
    const { preview } = cardOf(pane("claude--wizard-preview-q1.txt"), "preview-select");
    const other = { ...preview, coreSignature: `${preview.coreSignature}\nanother question` };
    const moved = { ...preview, options: preview.options.map((o, i) => ({ ...o, pointed: i === 1 })) };
    const optionOne = (): HTMLElement => screen.getByRole("button", { name: new RegExp(preview.options[0]!.label) });
    const onAction = vi.fn();
    await pressAcross(<PreviewSelectBlock preview={preview} onAction={onAction} />, <PreviewSelectBlock preview={other} onAction={onAction} />, optionOne);
    expect(onAction).not.toHaveBeenCalled();
    cleanup();
    await pressAcross(<PreviewSelectBlock preview={preview} onAction={onAction} />, <PreviewSelectBlock preview={moved} onAction={onAction} />, optionOne);
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
