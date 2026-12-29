import { expect, test, type Page } from "@playwright/test";

import { fixtureSnapshot } from "@/test/handlers";

import { installApiStub, installPaneWorld, paneCapture, pinLocale } from "./fixtures/api";
import { keepPhoneLayout } from "./fixtures/layout";

// A TAP COUNTS FOR THE DIALOG IT BEGAN ON, WITH A REAL FINGER (collie-81h). The unit layer spells the events out
// (src/components/press-guard*.test.tsx); what only an engine can say is which events a touch makes, where its click
// lands once the card was drawn anew under the finger, and where the focus goes when a button is switched off. The
// touches go through Chromium's own input pipeline (CDP `Input.dispatchTouchEvent`).
//
// The finger must lift before the browser reads a long press (500 ms), and a long press makes no click. So no case
// waits for a poll with the finger down: the next read of the pane is held back in the stub first, and let go once the
// finger is on the glass. The click itself is counted, so a touch that made none fails the case instead of passing it.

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

/** The pane on question A. A press of the first answer there brings the next question. */
async function openQuestion(page: Page) {
  const world = await installPaneWorld(page, {
    paneId: PANE_ID,
    snapshot: fixtureSnapshot,
    chat: { paneId: PANE_ID, available: false, reason: "no-log" },
    screens: SCREENS,
    start: "a",
    script: [{ on: "a", keys: ["1"], to: "next" }],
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

/** Touch the first answer, draw `name` under the finger, let go once `words` stand in `box`. */
async function touchAcross(page: Page, name: keyof typeof SCREENS, box: string, words: string) {
  const world = await openQuestion(page);
  const at = await world.answer.boundingBox();
  if (at === null) throw new Error("the first answer has no box");
  await page.evaluate(() => {
    document.documentElement.dataset.clicks = "0";
    window.addEventListener("click", () => (document.documentElement.dataset.clicks = String(Number(document.documentElement.dataset.clicks) + 1)), true);
  });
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
  await world.settle();
  return world.writes;
}

test("a finger down on question A and lifted on question B answers nothing", async ({ page }) => {
  expect(await touchAcross(page, "b", DOCK, "Staging wiped")).toEqual([]);
});

test("a finger down on a question that is only drawn again answers it once", async ({ page }) => {
  expect(await touchAcross(page, "again", "body", "Redrawn AskUserQuestion")).toEqual([`${PANE}/keys`]);
});

test("Enter twice across a change of question answers the first one only", async ({ page }) => {
  const { answer, writes, settle } = await openQuestion(page);
  await answer.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => writes).toEqual([`${PANE}/keys`]);
  // The next question is drawn and its answers are on again: the send is over.
  await expect(page.locator(DOCK).getByRole("button", { name: /Every night at three/u })).toBeEnabled();
  await page.keyboard.press("Enter");
  await settle();
  expect(writes).toEqual([`${PANE}/keys`]);
});
