import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines, type PromptModel } from "@/lib/blocks";
import { detectPromptSelect } from "@/lib/harness/claude/prompt-select";
import { holdHash, type HoldNote } from "@/lib/surface/hold";
import { stripSgr } from "@/lib/surface/plain";
import { HOLD_TAP_GUARD_MS, HookHoldCard } from "./hook-hold-card";
import { PromptSelectBlock } from "./prompt-select-block";

// A press begun on one dialog never ends on another (collie-tq9). A poll can redraw the card between
// the press and the release: another permission with the same `1. Yes` row. Were the button reused by
// row index, the release would fire the NEW card's handler and answer a request the person never read.
// So each card keys its option buttons by the dialog they answer: a new dialog is new buttons, the
// press and the release land on two elements, and no click fires. The same dialog redrawn keeps its
// buttons, so a press across a pointer move or a ticking row still answers.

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

  it("press Yes on permission A, the same dialog redraws with the pointer moved, release: Yes on A is answered", async () => {
    const onAction = vi.fn(() => true);
    const user = userEvent.setup();
    const { rerender } = render(<PromptSelectBlock prompt={PERM_A} onAction={onAction} />);
    await user.pointer({ keys: "[MouseLeft>]", target: yesButton() });
    act(() => rerender(<PromptSelectBlock prompt={PERM_A_MOVED} onAction={onAction} />));
    await user.pointer({ keys: "[/MouseLeft]", target: yesButton() });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith({ kind: "option", option: PERM_A_MOVED.options[0] });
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
