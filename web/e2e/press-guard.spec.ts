import { expect, test, type Page } from "@playwright/test";

import { fixtureSnapshot } from "@/test/handlers";

import { installApiStub, installPaneWorld, paneCapture, pinLocale, type PaneStep } from "./fixtures/api";
import { keepPhoneLayout } from "./fixtures/layout";

// A TAP COUNTS FOR THE DIALOG IT BEGAN ON, WITH A REAL FINGER (collie-81h). The unit layer spells the events out
// (src/components/press-guard*.test.tsx); what only an engine can say is which events a touch makes, where its click
// lands once the card was drawn anew under the finger, and where the focus goes when a button is switched off. The
// touches go through Chromium's own input pipeline (CDP `Input.dispatchTouchEvent`).
//
// The finger must lift before the browser reads a long press (500 ms), and a long press makes no click. So no case
// waits for a poll with the finger down: the next read of the pane is held back in the stub first, and let go once the
// finger is on the glass. The click itself is counted, and the button it landed on is named, so a touch that made none,
// or one that hit something else, fails the case instead of passing it.

test.use({ serviceWorkers: "block" });

const PANE_ID = "w1:p1";
const PANE = `/api/pane/${encodeURIComponent(PANE_ID)}`;
const DOCK = '[data-slot="card-dock"]';

/** `text` with `from` replaced, and an error when it is not there: two screens that do not differ prove nothing. */
function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`the capture lost "${from}"`);
  return text.replaceAll(from, to);
}

const A = paneCapture("claude--v2-1-353-ask-several-live-q1-first--w120");
const SCREENS = {
  a: A,
  /** Another question with rows of the same shape, so its first answer stands where A's did. */
  b: swap(swap(A, "nightly job run first", "nightly job be erased"), "Staging first", "Staging wiped"),
  /** A's own dialog, with a changed row in the transcript above it. */
  again: swap(A, "Call the AskUserQuestion", "Redrawn AskUserQuestion"),
  /** The question that follows A in the same form. */
  next: paneCapture("claude--v2-1-353-ask-several-live-q2-again--w120"),
};

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "app-phone", "a Chromium phone case: CDP touch, one viewport");
  await keepPhoneLayout(page);
  await pinLocale(page, "en");
  await page.addInitScript(() => window.localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" })));
  await installApiStub(page);
});

/** The keys the first answer sends, and what they do to question A: it goes on to the next one. */
const FIRST = ["1"];
const GOES_ON: readonly PaneStep[] = [
  { on: "a", keys: FIRST, to: "next" },
  { on: "again", keys: FIRST, to: "next" },
];
/** An answer of the next question, by which a case knows that one is drawn. */
const NEXT_ANSWER = /Every night at three/u;

/** The pane on question A. `script` is what the terminal does with the keys it gets. */
async function openQuestion(page: Page, script: readonly PaneStep[] = GOES_ON) {
  const world = await installPaneWorld(page, {
    paneId: PANE_ID,
    snapshot: fixtureSnapshot,
    chat: { paneId: PANE_ID, available: false, reason: "no-log" },
    screens: SCREENS,
    start: "a",
    script,
  });
  /** Everything the app sends that can answer a dialog. */
  const writes: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && (pathname.startsWith("/api/ask/") || /^\/api\/pane\/[^/]+\/(?:keys|reply)$/u.test(pathname))) writes.push(pathname);
  });

  let reads = 0;
  let waiting = 0;
  let gate: Promise<void> | null = null;
  await page.route(
    (url) => url.pathname === PANE,
    async (route) => {
      if (gate !== null) {
        waiting += 1;
        await gate;
      }
      reads += 1;
      return route.fallback();
    },
  );

  await page.goto(`/pane/${encodeURIComponent(PANE_ID)}`);
  const answer = page.locator(DOCK).getByRole("button", { name: /Staging first/u });
  await expect(answer).toBeEnabled();
  return {
    answer,
    writes,
    /** The keys of every key press the app sent, in order. */
    keys: () => world.sent.map((body) => body.keys),
    show: world.show,
    /** Hold the next read of the pane back. The function returned shows `name` and lets the read go. */
    holdRead: async () => {
      let open: (() => void) | undefined;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const before = waiting;
      await expect.poll(() => waiting, { timeout: 15_000 }).toBeGreaterThan(before);
      return (name: keyof typeof SCREENS) => {
        world.show(name);
        gate = null;
        open?.();
      };
    },
    /** Three more reads of the pane: a tap that counts reads it once and then writes, so by now it has. */
    settle: async () => {
      const before = reads;
      await expect.poll(() => reads, { timeout: 20_000 }).toBeGreaterThanOrEqual(before + 3);
    },
  };
}

/** Touch the first answer, draw `name` under the finger, let go once `words` stand in `box`. The one click this makes
 *  must land on the card's button that reads `landed`. */
async function touchAcross(page: Page, name: keyof typeof SCREENS, box: string, words: string, landed: RegExp) {
  const world = await openQuestion(page);
  const at = await world.answer.boundingBox();
  if (at === null) throw new Error("the first answer has no box");
  await page.evaluate((dock) => {
    const { dataset } = document.documentElement;
    dataset.clicks = "0";
    window.addEventListener(
      "click",
      (event) => {
        dataset.clicks = String(Number(dataset.clicks) + 1);
        const button = event.target instanceof Element ? event.target.closest(`${dock} button`) : null;
        dataset.clicked = button?.textContent ?? "no button of the card";
      },
      true,
    );
  }, DOCK);
  const cdp = await page.context().newCDPSession(page);
  const point = { x: Math.round(at.x + at.width / 2), y: Math.round(at.y + at.height / 2), id: 1, radiusX: 4, radiusY: 4, force: 1 };

  const show = await world.holdRead();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  show(name);
  // Looked for at every frame, in the page: the finger lifts on the frame after the one that drew it.
  await page.evaluate(
    ([selector, text]) =>
      new Promise<void>((resolve) => {
        const look = (): void => {
          if (document.querySelector(selector)?.textContent?.includes(text) === true) requestAnimationFrame(() => resolve());
          else requestAnimationFrame(look);
        };
        look();
      }),
    [box, words] as const,
  );
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.locator("html")).toHaveAttribute("data-clicks", "1");
  await expect(page.locator("html")).toHaveAttribute("data-clicked", landed);
  await world.settle();
  return world;
}

test("a finger down on question A and lifted on question B answers nothing", async ({ page }) => {
  const { writes } = await touchAcross(page, "b", DOCK, "Staging wiped", /Staging wiped/u);
  expect(writes).toEqual([]);
});

test("a finger down on a question that is only drawn again answers it once", async ({ page }) => {
  const { writes, keys } = await touchAcross(page, "again", "body", "Redrawn AskUserQuestion", /Staging first/u);
  expect(writes).toEqual([`${PANE}/keys`]);
  expect(keys()).toEqual([FIRST]);
  await expect(page.locator(DOCK).getByRole("button", { name: NEXT_ANSWER })).toBeVisible();
});

test("Enter twice across a change of question answers the first one only", async ({ page }) => {
  const { answer, writes, settle } = await openQuestion(page);
  await answer.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => writes).toEqual([`${PANE}/keys`]);
  // The next question is drawn and its answers are on again: the send is over.
  await expect(page.locator(DOCK).getByRole("button", { name: NEXT_ANSWER })).toBeEnabled();
  await page.keyboard.press("Enter");
  await settle();
  expect(writes).toEqual([`${PANE}/keys`]);
});

// Above, the send switches the answer off, and that alone takes the focus from it. Here the question changes under an
// answer that has the focus and is never off: the terminal is slow, so the first Enter's key has not moved the
// question yet when the person goes back to the answer.
test("Enter twice, and the question changes while the answer stays on: one write", async ({ page }) => {
  const { answer, writes, keys, show, settle } = await openQuestion(page, []);
  await answer.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => writes).toEqual([`${PANE}/keys`]);
  await expect(answer).toBeEnabled({ timeout: 15_000 });
  await answer.focus();
  await expect(answer).toBeFocused();

  // The button itself, whatever it reads: the next question must be drawn on it, and it must not go off on the way.
  const button = await answer.elementHandle();
  if (button === null) throw new Error("the first answer left the page");
  await button.evaluate((el) => {
    const { dataset } = document.documentElement;
    dataset.offs = "0";
    new MutationObserver(() => (dataset.offs = String(Number(dataset.offs) + 1))).observe(el, { attributes: true, attributeFilter: ["disabled"] });
  });
  show("next");
  await expect(page.locator(DOCK).getByRole("button", { name: NEXT_ANSWER })).toBeEnabled({ timeout: 15_000 });
  expect(await button.evaluate((el) => el.isConnected && el.textContent)).toMatch(NEXT_ANSWER);
  await expect(page.locator("html")).toHaveAttribute("data-offs", "0");

  await page.keyboard.press("Enter");
  await settle();
  expect(writes).toEqual([`${PANE}/keys`]);
  expect(keys()).toEqual([FIRST]);
});
