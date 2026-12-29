import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines, type WizardModel } from "@/lib/blocks";
import { readerBlocks } from "@/lib/surface/lift";
import { WizardBlock } from "./wizard-block";

// covers: web/src/hooks/use-press-guard.ts

// Which press a click belongs to (collie-81h, F13 to F16). The events are spelled out one by one, as a browser sends them: a click of a pointer carries
// `detail` 1 or more, a click of a key, a screen reader or a script carries 0.

const pane = (name: string): string => readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", name), "utf8");

const lifted = readerBlocks(splitLines(parseAnsi(pane("claude--v2-1-353-ask-several-live-q1-first--w120.txt"))), "claude").find((b) => b.kind === "wizard");
if (lifted?.kind !== "wizard" || lifted.wizard.phase !== "question") throw new Error("the fixture is no question step");
const A: Extract<WizardModel, { phase: "question" }> = lifted.wizard;
/** The same question with other choices behind the same digits. */
const B: WizardModel = { ...A, coreSignature: `${A.coreSignature}\nproduction`, signature: `${A.signature}\nproduction`, options: A.options.map((o) => ({ ...o, label: `${o.label} on production` })) };

const row = (at: number): HTMLElement => screen.getByRole("button", { name: new RegExp(A.options[at]!.label) });

/** Dialog A on screen; `redraw` puts B under the same buttons, `again` draws A anew. */
function cardA() {
  const onAction = vi.fn();
  const { rerender } = render(<WizardBlock wizard={A} onAction={onAction} />);
  return {
    onAction,
    redraw: () => act(() => rerender(<WizardBlock wizard={B} onAction={onAction} />)),
    again: () => act(() => rerender(<WizardBlock wizard={{ ...A }} onAction={onAction} />)),
  };
}

const MOUSE = { pointerId: 1, pointerType: "mouse", isPrimary: true };
const finger = (pointerId: number, isPrimary = true) => ({ pointerId, pointerType: "touch", isPrimary });
/** A tap's click. With `id` it names its pointer, as today's browsers do; without, as Safari did before 18. */
function pointerClick(el: HTMLElement, id?: number): void {
  const init = { bubbles: true, cancelable: true, detail: 1 };
  fireEvent(el, id === undefined ? new MouseEvent("click", init) : new PointerEvent("click", { ...init, pointerId: id }));
}

describe("two presses at once keep their own dialog (F13)", () => {
  it.each([["named by its click", 1], ["with a click that names no pointer", undefined]])("the mouse held on A answers nothing on B while Space is down there, %s", (_name, id) => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), MOUSE);
    redraw();
    act(() => row(1).focus());
    fireEvent.keyDown(row(1), { key: " " });
    fireEvent.pointerUp(row(0), MOUSE);
    pointerClick(row(0), id);
    expect(onAction).not.toHaveBeenCalled();
    // Space began on B, so its own click answers B.
    fireEvent.keyUp(row(1), { key: " " });
    fireEvent.click(row(1), { detail: 0 });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("two fingers: the one held on A answers nothing, the one put down on B answers", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(7));
    redraw();
    fireEvent.pointerDown(row(1), finger(8, false));
    fireEvent.pointerUp(row(1), finger(8, false));
    fireEvent.pointerUp(row(0), finger(7));
    pointerClick(row(0), 7);
    expect(onAction).not.toHaveBeenCalled();
    pointerClick(row(1), 8);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("control: both presses on one dialog both count", () => {
    const { onAction, again } = cardA();
    fireEvent.pointerDown(row(0), MOUSE);
    again();
    fireEvent.keyDown(row(1), { key: " " });
    fireEvent.pointerUp(row(0), MOUSE);
    pointerClick(row(0), 1);
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

describe("a touch with no pointer event is a press (F14)", () => {
  const touch = (el: HTMLElement) => ({ changedTouches: [{ identifier: 3, target: el }] });

  it("touched on A, let go on B: nothing", () => {
    const { onAction, redraw } = cardA();
    fireEvent.touchStart(row(0), touch(row(0)));
    redraw();
    fireEvent.touchEnd(row(0), touch(row(0)));
    pointerClick(row(0));
    expect(onAction).not.toHaveBeenCalled();
  });

  it("control: the same dialog redrawn answers", () => {
    const { onAction, again } = cardA();
    fireEvent.touchStart(row(0), touch(row(0)));
    again();
    fireEvent.touchEnd(row(0), touch(row(0)));
    pointerClick(row(0));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("control: a finger that sends both kinds of event leaves no press behind after a scroll", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(4));
    fireEvent.touchStart(row(0), touch(row(0)));
    fireEvent.pointerCancel(row(0), finger(4));
    fireEvent.touchEnd(row(0), touch(row(0)));
    redraw();
    pointerClick(row(0));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

describe("a press that was given up does not take a later click (F15)", () => {
  it.each([["a screen reader's click", 0], ["a tap that sends only its click", 1]])("pressed on A, let go outside the card, then %s on B: B is answered", (_name, detail) => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), MOUSE);
    fireEvent.pointerUp(document.body, MOUSE);
    redraw();
    fireEvent.click(row(0), { detail });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a finger let go off the button inside the card, then a screen reader's click on B: B is answered", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(5));
    fireEvent.pointerUp(row(0), finger(5));
    redraw();
    fireEvent.click(row(0), { detail: 0 });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("Space let go after the focus left: a screen reader's click on B is answered", async () => {
    const { onAction, redraw } = cardA();
    act(() => row(0).focus());
    fireEvent.keyDown(row(0), { key: " " });
    fireEvent.keyUp(document.body, { key: " " });
    redraw();
    await new Promise((done) => setTimeout(done, 5));
    fireEvent.click(row(0), { detail: 0 });
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

describe("a click that comes late is still its press's (F16)", () => {
  /** A finger let go on `el`, and its click `ms` after that, by the events' own clocks. */
  const releaseAndClick = (el: () => HTMLElement, ms: number, between: () => void): void => {
    const at = 5000;
    const stamped = (event: Event, value: number): Event => Object.defineProperty(event, "timeStamp", { value });
    fireEvent(el(), stamped(new PointerEvent("pointerup", { bubbles: true, ...finger(6) }), at));
    between();
    fireEvent(el(), stamped(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }), at + ms));
  };

  it("1050 ms and ten seconds after the release on A, B takes nothing", () => {
    for (const ms of [1050, 10_000]) {
      const { onAction, redraw } = cardA();
      fireEvent.pointerDown(row(0), finger(6));
      releaseAndClick(() => row(0), ms, redraw);
      expect(onAction).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("control: as late, on the same dialog, it answers", () => {
    const { onAction, again } = cardA();
    fireEvent.pointerDown(row(0), finger(6));
    releaseAndClick(() => row(0), 1050, again);
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

describe("a press that began before the card was there", () => {
  it("a finger put down on the page answers no card that comes up under it; the next tap does", async () => {
    render(<p>the chat</p>);
    fireEvent.pointerDown(screen.getByText("the chat"), finger(9));
    const { onAction } = cardA();
    fireEvent.pointerUp(row(0), finger(9));
    pointerClick(row(0), 9);
    expect(onAction).not.toHaveBeenCalled();
    await userEvent.click(row(0));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("control: the card taken away and drawn again for the same dialog keeps the tap", () => {
    const { onAction } = cardA();
    fireEvent.pointerDown(row(0), finger(9));
    cleanup();
    const again = cardA();
    fireEvent.pointerUp(row(0), finger(9));
    pointerClick(row(0), 9);
    expect(onAction).not.toHaveBeenCalled();
    expect(again.onAction).toHaveBeenCalledTimes(1);
  });

  it("an Enter still held from the card before does not click the new one", () => {
    const { onAction } = cardA();
    act(() => row(0).focus());
    fireEvent.keyDown(row(0), { key: "Enter", repeat: true });
    fireEvent.click(row(0), { detail: 0 });
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe("a pointer's click passes only when no other unclicked press on a card stands against it (F32, F33)", () => {
  it("A let go, the same pointer id down again on B, and only then A's click: nothing; B's own click is not lost for good", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(1));
    fireEvent.pointerUp(row(0), finger(1));
    redraw();
    fireEvent.pointerDown(row(0), finger(1));
    pointerClick(row(0), 1);
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.pointerUp(row(0), finger(1));
    pointerClick(row(0), 1);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("eight more fingers down on B do not make the page forget the one held on A", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(1));
    redraw();
    for (let id = 2; id <= 9; id++) fireEvent.pointerDown(row(0), finger(id, false));
    fireEvent.pointerUp(row(0), finger(1));
    pointerClick(row(0), 1);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("a finger held on A, a middle mouse button pressed and let go on B, then the finger's click with no pointer id: nothing", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(7));
    redraw();
    fireEvent.pointerDown(row(0), { ...MOUSE, button: 1 });
    fireEvent.pointerUp(row(0), { ...MOUSE, button: 1 });
    fireEvent.pointerUp(row(0), finger(7));
    pointerClick(row(0));
    expect(onAction).not.toHaveBeenCalled();
  });

  it.each([["with", true], ["without", false]])("a press on A that got no click costs one tap on B and no more, %s a pointer id", (_name, named) => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(3));
    fireEvent.pointerUp(row(0), finger(3));
    redraw();
    for (const id of [4, 5]) {
      fireEvent.pointerDown(row(0), finger(id));
      fireEvent.pointerUp(row(0), finger(id));
      pointerClick(row(0), named ? id : undefined);
    }
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a tap on a button that is off while A's send runs makes no click, and costs the first tap on B nothing", async () => {
    const onAction = vi.fn();
    const { rerender } = render(<WizardBlock wizard={A} onAction={onAction} disabled />);
    await userEvent.click(row(0));
    act(() => rerender(<WizardBlock wizard={B} onAction={onAction} />));
    await userEvent.click(row(0));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a finger whose release the page never saw is over when the next first finger goes down", () => {
    const { onAction, redraw } = cardA();
    fireEvent.pointerDown(row(0), finger(3));
    redraw();
    for (const id of [4, 5]) {
      fireEvent.pointerDown(row(0), finger(id));
      fireEvent.pointerUp(row(0), finger(id));
      pointerClick(row(0), id);
    }
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it.each([["with", 6], ["without", undefined]])("control: an ordinary tap over a redraw fires once, %s a pointer id", (_name, id) => {
    const { onAction, again } = cardA();
    fireEvent.pointerDown(row(0), finger(6));
    again();
    fireEvent.pointerUp(row(0), finger(6));
    again();
    pointerClick(row(0), id);
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
