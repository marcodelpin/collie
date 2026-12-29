import { useEffect, useLayoutEffect, useRef } from "react";

import type { PressGuard } from "@/hooks/use-press-guard";

// THE KEYBOARD'S PLACE ON A DOCKED CARD (collie-81h, F7). A browser takes the focus off a button that is switched
// off or leaves the page, and puts it on the body, so a person on a keyboard starts over from the top. On a card
// that happens in the middle of ordinary use: a send in flight switches the card's buttons off, and a form whose
// next step is another kind of question is drawn by another card.
//
// So the dock remembers a step arrow that had the focus (`data-focus-twin`) and gives it back once, to the same
// arrow when it is on again, or to its twin on the card that took the place. An answer never gets the focus back,
// not even on the card it was on: the card may ask something else by then, and a second Enter would answer a
// question the person has not read (F26). For the same reason an answer that still has the focus loses it when its
// card draws another dialog ({@link useAnswerFocus}, F30). A person who moved on, to another control or with a tap
// on the page, has given the place up.

/** The attribute that names a step arrow's twin across the cards of a dock. */
const FOCUS_TWIN = "data-focus-twin";

const isOff = (el: Element): boolean => el.matches(":disabled");

export function useKeptFocus(dock: HTMLElement | null): void {
  useEffect(() => {
    if (dock === null) return;
    let kept: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent) => {
      kept = event.target instanceof HTMLButtonElement && event.target.hasAttribute(FOCUS_TWIN) && dock.contains(event.target) ? event.target : null;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && dock.contains(event.target))) kept = null;
    };
    const giveBack = () => {
      if (kept === null) return;
      const { activeElement } = document;
      if (activeElement !== null && activeElement !== document.body) return;
      const heir = kept.isConnected ? kept : dock.querySelector<HTMLElement>(`[${FOCUS_TWIN}="${kept.getAttribute(FOCUS_TWIN)}"]`);
      if (heir === null) kept = null;
      else if (!isOff(heir)) heir.focus({ preventScroll: true });
    };
    const watch = new MutationObserver(giveBack);
    watch.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      watch.disconnect();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [dock]);
}

/**
 * Takes the focus off a button of `panel` that has no twin when the panel draws another dialog, by the same
 * comparison a press is held to. It is asked for the button and for the panel: a tick the person just set with the
 * keyboard changes the held row, and it is still the dialog they were on.
 */
export function useAnswerFocus<D>(panel: { readonly current: HTMLElement | null }, guard: PressGuard<D> | undefined): void {
  const drawn = useRef(guard);
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = guard;
    const { activeElement: focused } = document;
    if (before === undefined || guard === undefined || panel.current === null) return;
    if (!(focused instanceof HTMLButtonElement) || focused.hasAttribute(FOCUS_TWIN) || !panel.current.contains(focused)) return;
    const same = (control: Element): boolean => before.same === guard.same && guard.same(before.dialog, guard.dialog, control);
    if (!same(focused) && !same(panel.current)) focused.blur();
  });
}
