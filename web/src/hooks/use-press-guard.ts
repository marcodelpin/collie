import type { MouseEvent, SyntheticEvent } from "react";

import { hasWindow } from "@/lib/env";

// ONE PRESS, ONE DIALOG (collie-phw, collie-81h). A tap on a dialog card types into a real terminal, and a poll
// can redraw the card between the press and the release. This guard sits on the card's panel (option-button.tsx
// `PromptPanel`) and holds for every control in it: it keeps the dialog that was drawn when a press began and,
// when the click comes, drops the click before any button sees it if the card now draws another dialog. No
// control knows about it, so a redraw of the same dialog keeps every button, its focus and a tap in progress.
// Keying the buttons by their dialog did the opposite on both counts: it left the controls nobody had keyed open,
// and it lost ordinary taps and the keyboard's place.
//
// What "the same dialog" is, each kind's model says (lib/harness/*-model.ts, the `*ReadSame` comparators).
//
// WHICH PRESS A CLICK BELONGS TO is read off the events, never off a clock:
//
//   * `detail` splits the clicks. A pointer's click carries 1 or more; a key's, a screen reader's and
//     `element.click()` carry 0.
//   * A pointer's click belongs to the press with its `pointerId`. A browser whose click names no pointer (Safari
//     before 18, a touch with no pointer events): to a press that was let go of. However late it comes, for no other
//     pointer click can come without a press of its own before it.
//   * That reading can be wrong: an id is used again before the older click came, two devices press at once. So a
//     pointer's click passes only when its own press holds AND every other press that began on a card and got no
//     click yet holds too. In doubt the tap is dropped, once: a press let go of that has seen another pointer's click
//     go by, or was let go of on a button that is off, no longer stands against the next ones. Its own click still finds it.
//   * A key's click comes inside the key event that makes it: Enter's on the way down, repeats included, Space's on
//     the way up. A click with `detail` 0 at any other time began with no press, and counts for the dialog on
//     screen now. So a press that was given up never takes it.
//
// The presses are kept for the page, not for the card: a finger can go down on the chat, or on the card before
// this one, and its click still lands on whatever stands there when it lifts. Such a click answers nothing.
// The click is NOT asked to land on the control the press began on: a touch's click goes to what is under the
// finger at the release, and the press it belongs to is the same one.

/** What a card hands its panel: the dialog it draws now, and what "the same dialog" is for its kind. */
export interface PressGuard<D> {
  dialog: D;
  /** Whether `now` is, for a click on `control`, the dialog drawn when the press began. One function for each kind of
   *  dialog, made once: it also tells the kinds apart. */
  same: (pressed: D, now: D, control: Element) => boolean;
}

/** A panel's guard, as another panel's press reads it: `same` says of what kind the dialog is. */
interface DrawnDialog {
  readonly dialog: unknown;
  readonly same: unknown;
}

/** A press: a pointer's or a finger's, until its click; a key's, while it is down. */
interface Press {
  /** The event that began it, by which the panel under it finds it. Null: it began where the page did not see it. */
  began: Event | null;
  /** Whether `control`, on a panel that draws `now`, still stands for the dialog it began on. Null: it began on no guarded panel. */
  holds: ((now: DrawnDialog, control: Element) => boolean) | null;
  /** The panel's box, for a release outside it. */
  box: Element | null;
  pointer: number | null;
  /** The kind of pointer, `touch` or `mouse`; null for a press without pointer events. */
  kind: string | null;
  /** The finger, as touch events name it; null for a press without them. */
  touch: number | null;
  /** The browser's first finger. Only that one taps. */
  primary: boolean;
  released: boolean;
  /** No click of its own is due any more: another pointer's came after it was let go of, or it was let go of on a
   *  button that is off. It no longer stands against a click. */
  passed: boolean;
  /** A key held long enough to repeat. */
  repeated: boolean;
}

/** Presses of pointers and fingers, the passed ones first, then oldest first. A press is taken out by its click or its
 *  cancel. None is pushed out before a click went by, however many there are; of the passed ones {@link KEPT} stay. */
let presses: Press[] = [];
const KEPT = 8;
/** The keys that are down, and the one whose event is being handled now. */
const keys = new Map<string, Press>();
let keyNow: Press | null = null;
/** The presses the click being handled must hold for, its own first. Empty: it began with no press. */
let clicked: readonly Press[] = [];

const PRESS_KEYS: ReadonlySet<string> = new Set(["Enter", " "]);

const newPress = (began: Event | null, over: Partial<Press>): Press => ({ began, holds: null, box: null, pointer: null, kind: null, touch: null, primary: true, released: false, passed: false, repeated: false, ...over });

function add(press: Press): void {
  presses = [...presses, press];
}

function drop(press: Press | undefined): void {
  presses = presses.filter((p) => p !== press);
}

/** The press of this pointer that is down now. An older one with the same id was let go of, and waits for its click. */
const downNow = (event: PointerEvent): Press | undefined => presses.find((p) => p.pointer === event.pointerId && !p.released);

function onPointerDown(event: PointerEvent): void {
  // A pointer goes down once, and the first of its kind goes down when no other is: a press whose release the page
  // did not see is over. It stays, for its click may still come.
  for (const press of presses) {
    if (press.pointer === event.pointerId || (event.isPrimary && press.kind === event.pointerType)) press.released = true;
  }
  add(newPress(event, { pointer: event.pointerId, kind: event.pointerType, primary: event.isPrimary }));
}

function onPointerUp(event: PointerEvent): void {
  const press = downNow(event);
  if (press === undefined) return;
  press.released = true;
  // SAFETY: a pointer event on the window's capture path is dispatched on a node, or on the window itself.
  const target = event.target === window ? null : (event.target as Node);
  // A button that is off (a send is in flight) makes no click.
  if (target instanceof Element && target.closest(":disabled") !== null) press.passed = true;
  // Let go outside the panel it began on: no click comes. A panel that left the page says nothing about it.
  if (press.box?.isConnected === true && !press.box.contains(target)) drop(press);
}

function onTouchStart(event: TouchEvent): void {
  for (const touch of event.changedTouches) {
    // The finger's own pointer event came just before, on the same target: one press, not two.
    const pointed = presses.findLast((p) => p.pointer !== null && p.touch === null && !p.released && p.began?.target === touch.target);
    if (pointed === undefined) add(newPress(event, { touch: touch.identifier }));
    else pointed.touch = touch.identifier;
  }
}

/** The presses of these fingers that no pointer event tells about. */
const touchOnly = (event: TouchEvent): Press[] => [...event.changedTouches].flatMap((touch) => presses.filter((p) => p.pointer === null && p.touch === touch.identifier && !p.released));

function onKeyDown(event: KeyboardEvent): void {
  if (!PRESS_KEYS.has(event.key)) return;
  // A held key repeats, and all of it is the press that began it, also when the page did not hear that one.
  const press = event.repeat ? (keys.get(event.key) ?? newPress(null, {})) : newPress(event, {});
  press.repeated = event.repeat;
  keys.set(event.key, press);
  if (event.key === "Enter") handleNow(press);
}

function onKeyUp(event: KeyboardEvent): void {
  const press = keys.get(event.key);
  keys.delete(event.key);
  if (event.key === " " && press !== undefined) handleNow(press);
}

/** The key's click, if it makes one, comes before the browser goes on to its next task. */
function handleNow(press: Press): void {
  keyNow = press;
  setTimeout(() => {
    if (keyNow === press) keyNow = null;
  }, 0);
}

function onClick(event: globalThis.MouseEvent): void {
  if (event.detail === 0) {
    // A key pressed once outside every guarded panel is a page's own shortcut that clicks a button by script: that
    // click began here. A key that repeats walked onto the card, and its press began elsewhere.
    clicked = keyNow !== null && (keyNow.holds !== null || keyNow.repeated) ? [keyNow] : [];
    keyNow = null;
    return;
  }
  // A click is a PointerEvent in today's browsers and a MouseEvent, with no pointer id, in older ones.
  const named = "pointerId" in event ? presses.filter((p) => p.pointer === event.pointerId) : [];
  const from = named.length > 0 ? named : presses;
  const own = from.findLast((p) => p.released && p.primary) ?? from.findLast((p) => p.released) ?? from.at(-1);
  drop(own);
  clicked = own === undefined ? [] : [own, ...presses.filter((p) => p.holds !== null && !p.passed)];
  // A touch with no pointer events may end unseen, on a card that left the page: it is passed as if it had ended.
  const passed = presses.filter((p) => p.released || p.pointer === null);
  const down = presses.filter((p) => !passed.includes(p));
  for (const press of passed) press.passed = true;
  presses = [...passed.slice(-KEPT), ...down];
}

if (hasWindow()) {
  const options = { capture: true, passive: true } as const;
  window.addEventListener("pointerdown", onPointerDown, options);
  window.addEventListener("pointerup", onPointerUp, options);
  // The browser took the touch for a scroll: no click comes.
  window.addEventListener("pointercancel", (event) => drop(downNow(event)), options);
  window.addEventListener("touchstart", onTouchStart, options);
  window.addEventListener("touchend", (event) => touchOnly(event).forEach((p) => (p.released = true)), options);
  window.addEventListener("touchcancel", (event) => touchOnly(event).forEach(drop), options);
  window.addEventListener("keydown", onKeyDown, options);
  window.addEventListener("keyup", onKeyUp, options);
  window.addEventListener("click", onClick, options);
}

/**
 * The capture handlers of a card's panel. Without a guard they let everything through. A click with no press
 * before it (a screen reader's, `element.click()`) counts for the dialog now on screen.
 */
export function usePressGuard<D>(guard: PressGuard<D> | undefined) {
  /** A press that began in this panel keeps the dialog the panel draws now. */
  const begin = (event: SyntheticEvent) => {
    if (guard === undefined) return;
    const { dialog, same } = guard;
    for (const press of [...presses, ...keys.values()]) {
      if (press.began !== event.nativeEvent) continue;
      press.box = event.currentTarget;
      // A card of another kind compares by another function: another dialog. A card drawn anew for the same one is no other.
      // SAFETY: one `same` belongs to one kind of dialog, so the dialog beside it is a `D`.
      press.holds = (now, control) => now.same === same && same(dialog, now.dialog as D, control);
    }
  };

  return {
    onPointerDownCapture: begin,
    onTouchStartCapture: begin,
    onKeyDownCapture: begin,
    onClickCapture(event: MouseEvent) {
      if (guard === undefined) return;
      // SAFETY: a click React hands to this panel was dispatched on an element inside it.
      const control = event.target as Element;
      if (clicked.every((press) => press.holds?.(guard, control) === true)) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
