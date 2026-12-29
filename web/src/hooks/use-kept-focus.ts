import { useEffect } from "react";

// THE KEYBOARD'S PLACE ON A DOCKED CARD (collie-81h, F7). A browser takes the focus off a button that is switched
// off or leaves the page, and puts it on the body, so a person on a keyboard starts over from the top. On a card
// that happens in the middle of ordinary use: a send in flight switches the card's buttons off, and a form whose
// next step is another kind of question is drawn by another card.
//
// So the dock remembers the button that had the focus and gives it back once, to the same button when it is on
// again, or to its twin on the card that took the place. Only a button that says it has a twin
// (`data-focus-twin`) moves to another card: the step arrows. An answer never does, for a second Enter would then
// answer a question the person has not read. A person who moved on, to another control or with a tap on the page,
// has given the place up.

/** The attribute that names a control's twin across the cards of a dock. */
export const FOCUS_TWIN = "data-focus-twin";

const isOff = (el: Element): boolean => el.matches(":disabled");

export function useKeptFocus(dock: HTMLElement | null): void {
  useEffect(() => {
    if (dock === null) return;
    let kept: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent) => {
      kept = event.target instanceof HTMLButtonElement && dock.contains(event.target) ? event.target : null;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && dock.contains(event.target))) kept = null;
    };
    const giveBack = () => {
      if (kept === null) return;
      const { activeElement } = document;
      if (activeElement !== null && activeElement !== document.body) return;
      const twin = kept.getAttribute(FOCUS_TWIN);
      const heir = kept.isConnected ? kept : twin === null ? null : dock.querySelector<HTMLElement>(`[${FOCUS_TWIN}="${twin}"]`);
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
