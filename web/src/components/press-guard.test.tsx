import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines, type Block, type MultiSelectModel, type PreviewSelectModel, type StyledLine } from "@/lib/blocks";
import { readerBlocks } from "@/lib/surface/lift";
import { MenuBlock } from "./menu-block";
import { MultiSelectBlock } from "./multi-select-block";
import { PreviewSelectBlock } from "./preview-select-block";
import { PromptSelectBlock } from "./prompt-select-block";
import { WizardBlock } from "./wizard-block";

// covers: web/src/hooks/use-press-guard.ts
// covers: web/src/components/option-button.tsx

// The panel of a dialog card counts a press only for the dialog the person was looking at when it began
// (collie-phw). One guard on the panel holds for every control in it, and a redraw of the same dialog keeps
// the button, its focus and a tap in progress. The cases are the review's, F1 to F11 without F5: there the
// two forms differ only in the transcript above them, which the card does not show.

const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const pane = (name: string): string => readFileSync(join(FIXTURES, "panes", name), "utf8");
const golden = (name: string): string => readFileSync(join(FIXTURES, "ask-several-golden", name), "utf8");

type Card<K extends Block["kind"]> = Extract<Block, { kind: K }>;
function cardOf<K extends Block["kind"]>(text: string, kind: K): Card<K> {
  const block = readerBlocks(splitLines(parseAnsi(text)), "claude").find((b) => b.kind === kind);
  if (block === undefined) throw new Error(`the fixture lifts no ${kind} card`);
  // SAFETY: the find above matched this kind.
  return block as Card<K>;
}
/** `text` with `from` replaced, and an error when it is not there: a pair that does not differ proves nothing. */
function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`the fixture does not hold ${from}`);
  return text.replaceAll(from, to);
}

const button = (name: RegExp | string): HTMLElement => screen.getByRole("button", { name });

/** Hold `target()` on the first card, draw the second, let go where the finger is. */
async function pressAcross(first: ReactElement, second: ReactElement, target: () => HTMLElement, before?: (user: ReturnType<typeof userEvent.setup>) => Promise<void>): Promise<void> {
  const user = userEvent.setup();
  const { rerender } = render(first);
  await before?.(user);
  await user.pointer({ keys: "[MouseLeft>]", target: target() });
  act(() => rerender(second));
  await user.pointer({ keys: "[/MouseLeft]", target: target() });
}

/** Claude Code 2.1.353, question 1 of a form with several questions. */
const Q1 = pane("claude--v2-1-353-ask-several-live-q1-first--w120.txt");
const q1 = cardOf(Q1, "wizard").wizard;
if (q1.phase !== "question") throw new Error("the fixture is no question step");
const Q1_LABEL = q1.options[0]!.label;
const optionOne = (): HTMLElement => button(new RegExp(Q1_LABEL));
/** The same question with other choices behind the same digits. */
const q1Other = { ...q1, coreSignature: `${q1.coreSignature}\nproduction`, signature: `${q1.signature}\nproduction`, options: q1.options.map((o) => ({ ...o, label: `${o.label} on production` })) };

const manyCard = cardOf(pane("claude--v2-1-353-ask-several-live-q3-many-ticked--w120.txt"), "multi-select").multi;
if (manyCard.phase !== "checkbox" || manyCard.field === undefined) throw new Error("the fixture is no pick-many question with a field");
const many: Extract<MultiSelectModel, { phase: "checkbox" }> = { ...manyCard, pointer: "option", field: { ...manyCard.field, focused: false, pointer: "above" } };
const manyField = many.field!;

const legacyPreview = cardOf(pane("claude--wizard-preview-q1.txt"), "preview-select").preview;
const noted = (text: string): PreviewSelectModel => ({ ...legacyPreview, note: { state: "attached", text } });

describe("a press ends on the dialog it began on, whatever the control", () => {
  it("F1: Send answer held on one form's question does not answer another form's with the same words", async () => {
    const onAnswer = vi.fn(() => true);
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(button("Type your own answer"));
      await user.type(screen.getByRole("textbox"), "staging draft");
    };
    await pressAcross(<WizardBlock wizard={q1} onAction={vi.fn()} onAnswer={onAnswer} />, <WizardBlock wizard={q1Other} onAction={vi.fn()} onAnswer={onAnswer} />, () => button("Send answer"), open);
    expect.soft(onAnswer).not.toHaveBeenCalled();
    expect.soft(screen.queryByRole<HTMLTextAreaElement>("textbox")?.value).toBe("staging draft");
    cleanup();
    onAnswer.mockClear();

    const other = { ...many, signature: `${many.signature}\nproduction`, options: many.options.map((o) => ({ ...o, label: `${o.label} on production` })) };
    const blank = { ...manyField, text: "" };
    await pressAcross(<MultiSelectBlock multi={{ ...many, field: blank }} onAction={vi.fn()} onAnswer={onAnswer} />, <MultiSelectBlock multi={{ ...other, field: blank }} onAction={vi.fn()} onAnswer={onAnswer} />, () => button("Send answer"), open);
    expect.soft(onAnswer).not.toHaveBeenCalled();
  });

  it("F2: All held on the clipped Keep tab does not answer the Delete tab", async () => {
    const [keep, del] = [cardOf(golden("A-clipped-keep.ansi"), "prompt-select").prompt, cardOf(golden("A-clipped-delete.ansi"), "prompt-select").prompt];
    const onAction = vi.fn(() => true);
    await pressAcross(<PromptSelectBlock prompt={keep} onAction={onAction} />, <PromptSelectBlock prompt={del} onAction={onAction} />, () => button(/All/));
    expect.soft(onAction).not.toHaveBeenCalled();
  });

  it("F3: a number in brackets is part of the label: build 17 is not build 18", async () => {
    const build = (n: number) => {
      const text = swap(Q1, Q1_LABEL, `Deploy\u2026 (build ${String(n)})`);
      return cardOf(text, "wizard").wizard;
    };
    const onAction = vi.fn();
    await pressAcross(<WizardBlock wizard={build(17)} onAction={onAction} />, <WizardBlock wizard={build(18)} onAction={onAction} />, () => button(/Deploy/));
    expect.soft(onAction).not.toHaveBeenCalled();
    cleanup();
    onAction.mockClear();

    const label = many.options[0]!.label;
    const manyBuild = (n: number) => ({ ...many, signature: swap(many.signature, label, `Deploy\u2026 (build ${String(n)})`), options: many.options.map((o, i) => (i === 0 ? { ...o, label: `Deploy\u2026 (build ${String(n)})` } : o)) });
    await pressAcross(<MultiSelectBlock multi={manyBuild(17)} onAction={onAction} />, <MultiSelectBlock multi={manyBuild(18)} onAction={onAction} />, () => screen.getByRole("checkbox", { name: /Deploy/ }));
    expect.soft(onAction).not.toHaveBeenCalled();
  });

  it("F4: of two tabs with one name, the highlight says which is open", async () => {
    /** The older stepper with two tabs named Target, the highlight on the one at `at`. */
    const targets = (name: string, at: number): string => {
      const chip = (i: number) => (i === at ? "\u001b[30;48;2;177;185;249m \u2610 Target \u001b[0m" : " \u2610 Target ");
      const rows = pane(name).split("\n");
      const stepper = rows.findIndex((row) => row.includes("\u2714") && row.includes("Submit") && row.includes("\u2190"));
      if (stepper < 0) throw new Error("the fixture has no stepper");
      return rows.with(stepper, `\u2190 ${chip(0)}${chip(1)} \u2714 Submit  \u2192`).join("\n");
    };
    const onAction = vi.fn();
    const [w1, w2] = [0, 1].map((at) => cardOf(targets("claude--wizard-q1.txt", at), "wizard").wizard);
    await pressAcross(<WizardBlock wizard={w1!} onAction={onAction} />, <WizardBlock wizard={w2!} onAction={onAction} />, () => button(/Parser/));
    expect.soft(onAction).not.toHaveBeenCalled();
    cleanup();
    onAction.mockClear();
    const [m1, m2] = [0, 1].map((at) => cardOf(targets("claude--wizard-multiselect-q1.txt", at), "multi-select").multi);
    await pressAcross(<MultiSelectBlock multi={m1!} onAction={onAction} />, <MultiSelectBlock multi={m2!} onAction={onAction} />, () => screen.getAllByRole("checkbox")[0]!);
    expect.soft(onAction).not.toHaveBeenCalled();
    cleanup();
    onAction.mockClear();
    const [p1, p2] = [0, 1].map((at) => cardOf(targets("claude--wizard-preview-q1.txt", at), "preview-select").preview);
    await pressAcross(<PreviewSelectBlock preview={p1!} onAction={onAction} />, <PreviewSelectBlock preview={p2!} onAction={onAction} />, () => button(new RegExp(p1!.options[0]!.label)));
    expect.soft(onAction).not.toHaveBeenCalled();
  });

  it("F8: a typed row that says something else, and a literal [x] in a label, are another choice", async () => {
    const typed = (text: string) => ({ ...many, field: { ...manyField, text } });
    const onAction = vi.fn();
    await pressAcross(<MultiSelectBlock multi={typed("2")} onAction={onAction} />, <MultiSelectBlock multi={typed("kiwi")} onAction={onAction} />, () => screen.getAllByRole("checkbox").at(-1)!);
    expect.soft(onAction).not.toHaveBeenCalled();
    cleanup();
    onAction.mockClear();
    // The signature reads both labels alike: it holds every box blank.
    const literal = (label: string) => ({ ...many, options: many.options.map((o, i) => (i === 0 ? { ...o, label } : o)) });
    await pressAcross(<MultiSelectBlock multi={literal("Keep [x]")} onAction={onAction} />, <MultiSelectBlock multi={literal("Keep [ ]")} onAction={onAction} />, () => screen.getAllByRole("checkbox")[0]!);
    expect.soft(onAction).not.toHaveBeenCalled();
  });

  it("F9: Save note held on one question does not put the note on the next one", async () => {
    const next = { ...legacyPreview, question: "Which map should we use?", coreSignature: `${legacyPreview.coreSignature}\nmap` };
    const onAction = vi.fn();
    await pressAcross(<PreviewSelectBlock preview={legacyPreview} onAction={onAction} />, <PreviewSelectBlock preview={next} onAction={onAction} />, () => button("Save note"), async (user) => {
      await user.click(button("Add a note to this answer"));
      await user.type(screen.getByRole("textbox"), "staging note");
    });
    expect.soft(onAction).not.toHaveBeenCalled();
    expect.soft(screen.queryByRole<HTMLTextAreaElement>("textbox")?.value).toBe("staging note");
  });

  it("F10: another mockup under the same option, and another note, are something the person did not see", async () => {
    const redrawn = { ...legacyPreview, preview: legacyPreview.preview.map((row, i) => (i === 1 ? `${row} West 1` : row)) };
    const onAction = vi.fn();
    await pressAcross(<PreviewSelectBlock preview={legacyPreview} onAction={onAction} />, <PreviewSelectBlock preview={redrawn} onAction={onAction} />, () => button(new RegExp(legacyPreview.options[0]!.label)));
    expect.soft(onAction).not.toHaveBeenCalled();
    cleanup();
    onAction.mockClear();
    await pressAcross(<PreviewSelectBlock preview={noted("staging only")} onAction={onAction} />, <PreviewSelectBlock preview={noted("production only")} onAction={onAction} />, () => button("Remove note"));
    expect.soft(onAction).not.toHaveBeenCalled();
  });

  it("F11: Terminal and the editor's own buttons do not act on the card that came in between", async () => {
    const raw: StyledLine[] = cardOf(Q1, "wizard").lines;
    const card = (wizard: typeof q1) => <WizardBlock wizard={wizard} lines={raw} onAction={vi.fn()} onAnswer={vi.fn(() => true)} />;
    const terminal = (): HTMLElement => button("Show the terminal instead of this card");
    await pressAcross(card(q1), card(q1Other), terminal);
    expect.soft(screen.queryByRole("button", { name: "Show the terminal instead of this card" })).toBeInTheDocument();
    cleanup();
    const offer = (): HTMLElement => button("Type your own answer");
    await pressAcross(card(q1), card(q1Other), offer);
    expect.soft(screen.queryByRole("textbox")).toBeNull();
    cleanup();
    await pressAcross(card(q1), card(q1Other), () => screen.getAllByRole("button", { name: "Cancel" }).at(-1)!, async (user) => {
      await user.click(offer());
    });
    expect.soft(screen.getByRole("textbox")).toBeInTheDocument();
  });
});

describe("a redraw of the same dialog keeps the button, its focus and the tap", () => {
  const field = pane("claude--v2-1-353-ask-several-live-q4-typed--w120.txt");
  const onField = cardOf(field, "wizard").wizard;
  if (onField.phase !== "question" || onField.field === undefined) throw new Error("the fixture has no answer field");
  const fieldText = onField.field.text;
  const movedPointer = (() => {
    const rows = Q1.split("\n");
    const at = rows.findLastIndex((row) => row.includes("\u276f"));
    const next = rows.findIndex((row, i) => i > at && /2\. /.test(row));
    if (at < 0 || next < 0) throw new Error("the fixture has no pointer over a second row");
    return rows.with(at, rows[at]!.replace("\u276f", " ")).with(next, rows[next]!.replace(" ", "\u276f")).join("\n");
  })();

  it.each([
    ["the pointer moved", Q1, movedPointer],
    ["one more character typed", field, swap(field, fieldText, `${fieldText}y`)],
    ["a spinner above the form", `\u273b Working (4s)\r\n${Q1}`, `\u273b Working (5s)\r\n${Q1}`],
    ["an option recoloured", Q1, swap(Q1, Q1_LABEL, `\u001b[38;5;99m${Q1_LABEL}`)],
  ])("F6: %s", async (_name, before, after) => {
    const [a, b] = [cardOf(before, "wizard").wizard, cardOf(after, "wizard").wizard];
    if (a.phase !== "question") throw new Error("the fixture is no question step");
    const label = a.options[0]!.label;
    const one = (): HTMLElement => button(new RegExp(label));
    const onAction = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<WizardBlock wizard={a} onAction={onAction} />);
    const held = one();
    held.focus();
    await user.pointer({ keys: "[MouseLeft>]", target: held });
    act(() => rerender(<WizardBlock wizard={b} onAction={onAction} />));
    expect(one()).toBe(held);
    expect(held).toHaveFocus();
    await user.pointer({ keys: "[/MouseLeft]", target: held });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("F7: Enter on Next step twice goes two steps", async () => {
    const q2 = cardOf(pane("claude--v2-1-353-ask-several-live-q2-after-digit--w120.txt"), "wizard").wizard;
    const onAction = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<WizardBlock wizard={q1} onAction={onAction} />);
    act(() => button("Next step").focus());
    await user.keyboard("{Enter}");
    act(() => rerender(<WizardBlock wizard={q2} onAction={onAction} />));
    expect(button("Next step")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onAction.mock.calls).toEqual([[["Right"]], [["Right"]]]);
  });

  it("another row's tick redrawn and a field still being typed keep a tap on a pick-many question", async () => {
    const ticked = { ...many, steps: many.steps!.map((s) => ({ label: s.label, current: s.current, answered: s.current ? !s.answered : s.answered })), options: many.options.map((o, i) => ({ n: o.n, label: o.label, description: o.description, checked: i === 0 ? o.checked : !o.checked })) };
    const typing = (text: string) => ({ ...many, pointer: "field" as const, field: { ...manyField, text, focused: true, pointer: "on" as const } });
    for (const [a, b] of [[many, ticked], [typing("ki"), typing("kiw")]] as const) {
      const onAction = vi.fn();
      await pressAcross(<MultiSelectBlock multi={a} onAction={onAction} />, <MultiSelectBlock multi={b} onAction={onAction} />, () => screen.getAllByRole("checkbox")[0]!);
      expect(onAction).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });
});

describe("what a press is", () => {
  const two = (onAction: () => void) => [<WizardBlock key="a" wizard={q1} onAction={onAction} />, <WizardBlock key="a" wizard={q1Other} onAction={onAction} />] as const;

  it("a click with no press before it counts for the dialog on screen", () => {
    const onAction = vi.fn();
    const [a, b] = two(onAction);
    const { rerender } = render(a);
    rerender(b);
    act(() => optionOne().click());
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("the next tap after a dropped one answers", async () => {
    const onAction = vi.fn();
    const [a, b] = two(onAction);
    await pressAcross(a, b, optionOne);
    expect(onAction).not.toHaveBeenCalled();
    await userEvent.click(optionOne());
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("Space held on one question and let go on the next answers nothing, and neither does Enter held down", async () => {
    const onAction = vi.fn();
    const [a, b] = two(onAction);
    const user = userEvent.setup();
    const { rerender } = render(a);
    act(() => optionOne().focus());
    await user.keyboard("[Space>]");
    act(() => rerender(b));
    // The change of question took the focus off the answer (F30): the person puts it back each time.
    act(() => optionOne().focus());
    await user.keyboard("[/Space]");
    expect(onAction).not.toHaveBeenCalled();

    act(() => rerender(a));
    act(() => optionOne().focus());
    await user.keyboard("{Enter>}");
    expect(onAction).toHaveBeenCalledTimes(1);
    act(() => rerender(b));
    act(() => optionOne().focus());
    // What a browser sends for a key that is still down: a repeat, and its click.
    fireEvent.keyDown(optionOne(), { key: "Enter", repeat: true });
    fireEvent.click(optionOne());
    expect(onAction).toHaveBeenCalledTimes(1);
    await user.keyboard("{/Enter}");
    await user.keyboard("{Enter}");
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("a press the browser took for a scroll is over: a click later is its own", () => {
    const onAction = vi.fn();
    const [a, b] = two(onAction);
    const { rerender } = render(a);
    fireEvent.pointerDown(optionOne());
    fireEvent.pointerCancel(optionOne());
    rerender(b);
    act(() => optionOne().click());
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a second finger does not renew the first one's press", () => {
    const onAction = vi.fn();
    const [a, b] = two(onAction);
    const { rerender } = render(a);
    fireEvent.pointerDown(optionOne(), { pointerId: 1, isPrimary: true });
    rerender(b);
    fireEvent.pointerDown(optionOne(), { pointerId: 2, isPrimary: false });
    fireEvent.pointerUp(optionOne(), { pointerId: 1, isPrimary: true });
    fireEvent.click(optionOne(), { detail: 1 });
    expect(onAction).not.toHaveBeenCalled();
    // The second finger lifts too: one that stays down counts against every later tap.
    fireEvent.pointerCancel(optionOne(), { pointerId: 2, isPrimary: false });
  });
});

describe("a menu's arrows and its commit key", () => {
  const { menu, lines } = cardOf(pane("claude--menu-model-picker.txt"), "menu");
  const moved = { ...menu, signature: `${menu.signature}\nmoved` };

  it("an arrow keeps its tap while the highlight moves; the commit key does not, for it takes the highlighted row", async () => {
    const onAction = vi.fn();
    const commit = menu.actions.find((action) => !action.cancel)!.label;
    await pressAcross(<MenuBlock menu={menu} lines={lines} onAction={onAction} />, <MenuBlock menu={moved} lines={lines} onAction={onAction} />, () => button(commit));
    expect(onAction).not.toHaveBeenCalled();
    cleanup();
    await pressAcross(<MenuBlock menu={menu} lines={lines} onAction={onAction} />, <MenuBlock menu={moved} lines={lines} onAction={onAction} />, () => button("Move down"));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
