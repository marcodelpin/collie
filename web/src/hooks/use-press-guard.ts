import { useEffect, useRef } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";

// ONE PRESS, ONE DIALOG (collie-phw). A tap on a dialog card types into a real terminal, and a poll can
// redraw the card between the press and the release. This guard sits on the card's panel
// (option-button.tsx `PromptPanel`) and holds for every control in it: it keeps the dialog that was drawn
// when a press began and, when the click comes, drops the click before any button sees it if the card now
// draws another dialog. No control knows about it, so a redraw of the same dialog keeps every button, its
// focus and a tap in progress. Keying the buttons by their dialog did the opposite on both counts: it left
// the controls nobody had keyed open, and it lost ordinary taps and the keyboard's place.
//
// What "the same dialog" is, each kind's model says (lib/harness/*-model.ts, the `*ReadSame` comparators).

/** What a card hands its panel: the dialog it draws now, and what "the same dialog" is for its kind. */
export interface PressGuard<D> {
  dialog: D;
  /** Whether `now` is, for a click on `control`, the dialog drawn when the press began. */
  same: (pressed: D, now: D, control: Element) => boolean;
}

/** A press in progress, or one just let go of whose click has not come. */
interface Press<D> {
  dialog: D;
  /** The key that began it, null for a pointer. */
  key: string | null;
  /** The pointer that began it, null for a key. */
  pointer: number | null;
  /** When it was let go (`Event.timeStamp`); null while it is held. */
  endedAt: number | null;
}

/** How long after the release a click still belongs to the press. A browser may hold a tap's click for 300 ms. */
const CLICK_AFTER_MS = 1000;

const PRESS_KEYS: ReadonlySet<string> = new Set(["Enter", " "]);

/**
 * The capture handlers of a card's panel. Without a guard they let everything through. A click with no press
 * before it (a screen reader's, `element.click()`) counts for the dialog now on screen.
 */
export function usePressGuard<D>(guard: PressGuard<D> | undefined) {
  const press = useRef<Press<D> | null>(null);

  // The release is heard on the window: the finger or the focus may have left the panel by then.
  useEffect(() => {
    const drop = () => {
      press.current = null;
    };
    const onPointerUp = (event: globalThis.PointerEvent) => {
      if (press.current?.pointer === event.pointerId) press.current.endedAt = event.timeStamp;
    };
    // The browser took the touch for a scroll: no click comes.
    const onPointerCancel = (event: globalThis.PointerEvent) => {
      if (press.current?.pointer === event.pointerId) drop();
    };
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (press.current?.key !== event.key) return;
      // Enter clicks when it goes down, Space when it comes up.
      if (event.key === "Enter") drop();
      else press.current.endedAt = event.timeStamp;
    };
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", drop);
    return () => {
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", drop);
    };
  }, []);

  return {
    onPointerDownCapture(event: PointerEvent) {
      if (guard === undefined) return;
      // A second finger never clicks, and must not renew the press the first one began.
      const held = press.current !== null && press.current.pointer !== null && press.current.endedAt === null;
      if (held && !event.isPrimary) return;
      press.current = { dialog: guard.dialog, key: null, pointer: event.pointerId, endedAt: null };
    },
    onKeyDownCapture(event: KeyboardEvent) {
      // A held Enter clicks again and again: all of it is the press that began it.
      if (guard === undefined || event.repeat || !PRESS_KEYS.has(event.key)) return;
      press.current = { dialog: guard.dialog, key: event.key, pointer: null, endedAt: null };
    },
    onClickCapture(event: MouseEvent) {
      const began = press.current;
      if (guard === undefined || began === null) return;
      if (began.key !== "Enter") press.current = null;
      if (began.endedAt !== null && event.timeStamp - began.endedAt > CLICK_AFTER_MS) return;
      // SAFETY: a click React hands to this panel was dispatched on an element inside it.
      if (guard.same(began.dialog, guard.dialog, event.target as Element)) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
