import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines, type Block } from "@/lib/blocks";
import { readerBlocks } from "@/lib/surface/lift";
import { CardDock } from "./card-dock";

// covers: web/src/hooks/use-kept-focus.ts
// covers: web/src/components/card-dock.tsx

// The keyboard's place while the dock draws the next step, and while a send is in flight (collie-81h, F7).

const pane = (name: string): string => readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", name), "utf8");
const blocksOf = (name: string): Block[] => readerBlocks(splitLines(parseAnsi(pane(name))), "claude");

const Q1 = "claude--v2-1-353-ask-several-live-q1-first--w120.txt";
const Q2 = "claude--v2-1-353-ask-several-live-q2-again--w120.txt";
const Q3 = "claude--v2-1-353-ask-several-live-q3-many-open--w120.txt";
const MOUSE = { pointerId: 1, pointerType: "mouse", isPrimary: true };

describe("the keyboard keeps its place (F7)", () => {
  const next = (): HTMLElement => screen.getByRole("button", { name: "Next step" });
  const dock = (name: string, onWizardAction: (keys: string[]) => void | Promise<void>, onMultiSelectAction = vi.fn()) => (
    <CardDock blocks={blocksOf(name)} onWizardAction={onWizardAction} onMultiSelectAction={onMultiSelectAction} />
  );

  it("Next on a question, and the dock draws a pick-many step in its place: Enter again goes on", async () => {
    const user = userEvent.setup();
    const [wizard, many] = [vi.fn(), vi.fn()];
    const { rerender } = render(dock(Q2, wizard, many));
    act(() => next().focus());
    await user.keyboard("{Enter}");
    const before = next();
    act(() => rerender(dock(Q3, wizard, many)));
    expect(next()).not.toBe(before);
    await waitFor(() => expect(next()).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(wizard).toHaveBeenCalledTimes(1);
    expect(many).toHaveBeenCalledTimes(1);
  });

  it("a send in flight: the button that was off for it has the focus back when it is on again", async () => {
    let done = (): void => undefined;
    const pending = new Promise<void>((resolve) => {
      done = resolve;
    });
    const user = userEvent.setup();
    render(dock(Q1, () => pending));
    act(() => next().focus());
    await user.keyboard("{Enter}");
    expect(next()).toBeDisabled();
    // What a browser does with a focused button that went off. jsdom leaves the focus on it, and blurs no button
    // that is off.
    act(() => {
      const button = next();
      button.removeAttribute("disabled");
      button.blur();
      button.setAttribute("disabled", "");
    });
    expect(document.body).toHaveFocus();
    await act(async () => {
      done();
      await pending;
    });
    await waitFor(() => expect(next()).toHaveFocus());
  });

  it("control: a person who went on to another field keeps that one", async () => {
    const user = userEvent.setup();
    const page = (name: string) => (
      <>
        <input aria-label="message" />
        {dock(name, vi.fn())}
      </>
    );
    const { rerender } = render(page(Q2));
    act(() => next().focus());
    await user.click(screen.getByRole("textbox", { name: "message" }));
    act(() => rerender(page(Q3)));
    await new Promise((settle) => setTimeout(settle, 5));
    expect(screen.getByRole("textbox", { name: "message" })).toHaveFocus();
  });

  it("control: a tap on the page gives the place up, and no answer row takes it", async () => {
    const { rerender } = render(dock(Q2, vi.fn()));
    act(() => next().focus());
    fireEvent.pointerDown(document.body, MOUSE);
    act(() => next().blur());
    act(() => rerender(dock(Q3, vi.fn())));
    await new Promise((settle) => setTimeout(settle, 5));
    expect(document.body).toHaveFocus();
    cleanup();

    const again = render(dock(Q2, vi.fn()));
    act(() => screen.getAllByRole("button").find((b) => b.textContent?.startsWith("1"))!.focus());
    act(() => again.rerender(dock(Q3, vi.fn())));
    await new Promise((settle) => setTimeout(settle, 5));
    expect(document.body).toHaveFocus();
  });
});
