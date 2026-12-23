import { useState, type ComponentProps } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTO_SEND_FOR_MS, AUTO_SEND_GAP_MS } from "@/lib/auto-send";
import { __resetDraftPrune } from "@/lib/drafts";
import { __resetPending } from "@/lib/durable-pending";
import { t } from "@/lib/i18n";
import { markLive, resetLiveness } from "@/lib/liveness";
import { __forgetSendAgainMemory } from "@/lib/send-again";
import { __forgetSendIntentMemory, loadIntent } from "@/lib/send-intent";
import { clearStatus } from "@/lib/status";
import { sendAnswer } from "@/test/handlers";
import { server } from "@/test/setup";
import { Composer } from "./composer";

// A plain send to an agent that does not draw yet is tried again by itself (lib/auto-send.ts, collie-elw). The fake
// bridge keeps what LANDED in the pane, so a message that went out twice shows as two entries.

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  clearStatus();
  resetLiveness();
  markLive("w1:p1");
  sessionStorage.clear();
  localStorage.clear();
  __resetDraftPrune();
  __forgetSendAgainMemory();
  __forgetSendIntentMemory();
  __resetPending();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const WAITS = t("composer.protocol.notDrawingRetry");
const GAVE_UP = t("composer.protocol.notDrawing");

type End = "shell" | "frozen" | "sent" | "busy" | "unknown" | "lost" | "frozenOther";

/** The bridge: each request gets the next end (the last one repeats). `hold` keeps answers back until released. */
function fakeBridge(ends: End[]) {
  const posts: { id: string; text: string; mode: string }[] = [];
  const landed: string[] = [];
  let wait: Promise<void> | null = null;
  server.use(
    http.post(/\/api\/send$/, async ({ request }) => {
      // SAFETY: the composer posts a SendRequestBody, which has these three fields.
      const body = (await request.json()) as { id: string; text: string; mode: string };
      posts.push(body);
      const end = ends.length > 1 ? ends.shift()! : ends[0]!;
      if (wait !== null) await wait;
      if (end === "sent" || end === "unknown" || end === "lost") landed.push(body.text);
      if (end === "lost") return HttpResponse.json({ error: "boom" }, { status: 500 });
      if (end === "frozen") return HttpResponse.json({ ...sendAnswer(body.id, "refused", "probe_failed", { offers: ["keys"], detail: "English words of the bridge" }), cause: "not_drawing" });
      if (end === "frozenOther") return HttpResponse.json({ ...sendAnswer(body.id, "refused", "probe_failed", { offers: ["keys"] }), cause: "late_keys" });
      if (end === "shell") return HttpResponse.json({ ...sendAnswer(body.id, "refused", "draft_present", { offers: ["replace", "cancel"] }), rowsHash: "h1", draftText: "!" });
      if (end === "busy") return HttpResponse.json(sendAnswer(body.id, "refused", "busy", { offers: ["keys"] }));
      if (end === "unknown") return HttpResponse.json(sendAnswer(body.id, "unknown", "no_evidence", { offers: ["keys"] }));
      return HttpResponse.json(sendAnswer(body.id, "sent"));
    }),
  );
  /** Hold every answer from now on; the returned call lets them go. */
  const hold = () => {
    let open: () => void = () => undefined;
    wait = new Promise<void>((resolve) => {
      open = resolve;
    });
    return () => {
      wait = null;
      open();
    };
  };
  return { posts, landed, hold };
}

function mount(first: Partial<ComponentProps<typeof Composer>> = {}) {
  let update: (next: Partial<ComponentProps<typeof Composer>>) => void = () => undefined;
  function Harness() {
    const [over, setOver] = useState(first);
    update = (next) => act(() => setOver((was) => ({ ...was, ...next })));
    return (
      <Composer
        paneId="w1:p1"
        agent="claude"
        isShell={false}
        gone={false}
        readOnly={false}
        surface={{ revision: 1, turn: "idle", modal: "none", composer: "empty" }}
        text="pane output"
        terminalDraft={null}
        rawTerminalDraft={null}
        prefs={{ wrap: true, fontSize: 11, draftFontSize: 14, chatFontSize: 14, fontFamily: "system", rawTerminal: false, tapToFocus: true, expandClippedReply: true, stretchText: false }}
        display={{ open: false, onToggle: vi.fn() }}
        onSent={vi.fn()}
        {...over}
      />
    );
  }
  const view = render(<RouterProvider router={createMemoryRouter([{ path: "/", element: <Harness /> }])} />);
  return { update: (next: Partial<ComponentProps<typeof Composer>>) => update(next), unmount: view.unmount };
}

const person = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
function field(): HTMLTextAreaElement {
  // SAFETY: the composer's field is a textarea.
  return screen.getAllByRole("textbox").find((box) => box.tagName === "TEXTAREA") as HTMLTextAreaElement;
}
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const idle = () => waitFor(() => expect(document.querySelector("[data-slot='composer-primary'] .animate-spin")).toBeNull());

/** The notice that promises another try is gone (it stays in the tree while it closes). */
const noticeGone = () => waitFor(() => expect(screen.queryByText(WAITS)).toBeNull());

/** Type and tap Send, and wait until the first answer (an agent that does not draw) is on screen. */
async function sendIntoFrozen(user: ReturnType<typeof person>, words = "carry on") {
  await user.type(field(), words);
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText(WAITS);
  await idle();
}
/** Long enough for several more tries, had one been planned. */
async function nothingMore(posts: readonly unknown[], count: number) {
  await pass(AUTO_SEND_GAP_MS * 4);
  expect(posts).toHaveLength(count);
}

describe("a plain send to an agent that does not draw yet", () => {
  it("stops and asks when somebody turned the agent's box to shell mode meanwhile, and Replace sends the message", async () => {
    const user = person();
    const { posts, landed } = fakeBridge(["frozen", "shell", "sent"]);
    mount();
    await sendIntoFrozen(user);
    await pass(AUTO_SEND_GAP_MS);
    const modal = await screen.findByTestId("send-offer-modal");
    expect(modal).toHaveTextContent(t("composer.protocol.draftSheet.shellMode"));
    expect(modal.querySelector("[data-slot='offer-draft'] blockquote")).toHaveTextContent(/^!$/u);
    expect(screen.queryByRole("button", { name: /^Add to it/u })).toBeNull();
    await nothingMore(posts, 2);
    expect(landed).toEqual([]);
    await user.click(screen.getByRole("button", { name: /^Replace/u }));
    await waitFor(() => expect(landed).toEqual(["carry on"]));
    expect(posts.at(-1)).toMatchObject({ mode: "replace", rowsHash: "h1" });
  });

  it("goes again by itself under a new id each time, and lands once", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "frozen", "frozen", "sent"]);
    mount();
    await sendIntoFrozen(user);
    // The words are back in the box, and the notice is the phone's own sentence only.
    expect(field().value).toBe("carry on");
    expect(screen.queryByText("English words of the bridge")).toBeNull();
    for (let tries = 2; tries <= 4; tries += 1) {
      await pass(AUTO_SEND_GAP_MS);
      await waitFor(() => expect(bridge.posts).toHaveLength(tries));
      await idle();
    }
    await waitFor(() => expect(field().value).toBe(""));
    await noticeGone();
    await nothingMore(bridge.posts, 4);
    expect(bridge.landed).toEqual(["carry on"]);
    expect(new Set(bridge.posts.map((post) => post.id)).size).toBe(4);
    expect(bridge.posts.every((post) => post.mode === "send" && post.text === "carry on")).toBe(true);
  });

  it("keeps the notice and the words in place while a try is on its way", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    mount();
    await sendIntoFrozen(user);
    const release = bridge.hold();
    await pass(AUTO_SEND_GAP_MS);
    await waitFor(() => expect(bridge.posts).toHaveLength(2));
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    expect(field().value).toBe("carry on");
    release();
    await waitFor(() => expect(field().value).toBe(""));
  });

  it("gives up when the time is over, keeps the words, and says that nothing was typed", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen"]);
    mount();
    const started = Date.now();
    await sendIntoFrozen(user);
    while (screen.queryByText(WAITS) !== null && Date.now() - started < AUTO_SEND_FOR_MS * 2) await pass(1_000);
    expect(Date.now() - started).toBeLessThanOrEqual(AUTO_SEND_FOR_MS + 5_000);
    expect(screen.getByText(GAVE_UP)).toBeInTheDocument();
    expect(bridge.posts.length).toBeGreaterThan(5);
    await nothingMore(bridge.posts, bridge.posts.length);
    expect(field().value).toBe("carry on");
    expect(bridge.landed).toEqual([]);
  });

  // The two ends after which the text may be in the pane: another request under a new id could double it.
  it.each(["unknown", "lost"] as const)("never goes again after an answer that is %s", async (end) => {
    const user = person();
    const bridge = fakeBridge(["frozen", end, "sent"]);
    mount();
    await sendIntoFrozen(user);
    await pass(AUTO_SEND_GAP_MS);
    await waitFor(() => expect(bridge.posts).toHaveLength(2));
    await idle();
    await nothingMore(bridge.posts, 2);
    expect(bridge.landed).toEqual(["carry on"]);
    await noticeGone();
    // A lost answer keeps its id for the person's own tap, so the bridge can answer that one from its receipt.
    if (end !== "lost") return;
    expect(loadIntent(undefined, "w1:p1")?.requestId).toBe(bridge.posts[1]!.id);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(bridge.posts).toHaveLength(3));
    expect(bridge.posts[2]!.id).toBe(bridge.posts[1]!.id);
  });

  it.each(["busy", "frozenOther"] as const)("stops at another refusal (%s)", async (end) => {
    const user = person();
    const bridge = fakeBridge(["frozen", end, "sent"]);
    mount();
    await sendIntoFrozen(user);
    await pass(AUTO_SEND_GAP_MS);
    await waitFor(() => expect(bridge.posts).toHaveLength(2));
    await idle();
    await nothingMore(bridge.posts, 2);
    await noticeGone();
  });
});

describe("the person ends the tries", () => {
  it("by changing the text", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    mount();
    await sendIntoFrozen(user);
    await user.type(field(), "!");
    await noticeGone();
    await nothingMore(bridge.posts, 1);
    expect(field().value).toBe("carry on!");
  });

  it("by changing the text while a try is on its way: that try is the last one", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "frozen", "sent"]);
    mount();
    await sendIntoFrozen(user);
    const release = bridge.hold();
    await pass(AUTO_SEND_GAP_MS);
    await waitFor(() => expect(bridge.posts).toHaveLength(2));
    await user.type(field(), "!");
    release();
    await idle();
    await nothingMore(bridge.posts, 2);
    expect(field().value).toBe("carry on!");
    await noticeGone();
  });

  it("by tapping Send: the tap sends at once, and the planned try does not follow it", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    mount();
    await sendIntoFrozen(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(bridge.posts).toHaveLength(2));
    await nothingMore(bridge.posts, 2);
    expect(bridge.landed).toEqual(["carry on"]);
  });

  // The words stay in the box after such an answer, so only the ended plan keeps the message from going out twice.
  it("by tapping Send, also when that send ends unknown", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "unknown", "sent"]);
    mount();
    await sendIntoFrozen(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(bridge.posts).toHaveLength(2));
    await idle();
    await nothingMore(bridge.posts, 2);
    expect(field().value).toBe("carry on");
    expect(bridge.landed).toEqual(["carry on"]);
  });

  it("by closing the notice", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    mount();
    await sendIntoFrozen(user);
    await user.click(screen.getByRole("button", { name: /dismiss|close|hide/i }));
    await nothingMore(bridge.posts, 1);
    expect(field().value).toBe("carry on");
  });

  it("by leaving the pane, for another pane or for another page", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "frozen", "sent"]);
    const view = mount();
    await sendIntoFrozen(user);
    markLive("w1:p2");
    view.update({ paneId: "w1:p2" });
    await nothingMore(bridge.posts, 1);
    view.unmount();
    mount();
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(WAITS);
    cleanup();
    await nothingMore(bridge.posts, 2);
    expect(bridge.landed).toEqual([]);
  });

  it("by leaving the pane while the first send is on its way", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    const view = mount();
    const release = bridge.hold();
    await user.type(field(), "carry on");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(bridge.posts).toHaveLength(1));
    markLive("w1:p2");
    view.update({ paneId: "w1:p2" });
    release();
    await nothingMore(bridge.posts, 1);
  });
});

describe("what is never tried again by itself", () => {
  it("a command", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    mount();
    await user.type(field(), "/compact");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(GAVE_UP);
    await nothingMore(bridge.posts, 1);
  });

  it("a text whose box the person has filled with other words since", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    mount();
    const release = bridge.hold();
    await user.type(field(), "carry on");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(bridge.posts).toHaveLength(1));
    await user.type(field(), "next");
    release();
    await screen.findByText(GAVE_UP);
    await nothingMore(bridge.posts, 1);
    expect(field().value).toBe("next");
  });

  it("a text when the pane has become read-only before the next try", async () => {
    const user = person();
    const bridge = fakeBridge(["frozen", "sent"]);
    const view = mount();
    await sendIntoFrozen(user);
    view.update({ readOnly: true });
    await nothingMore(bridge.posts, 1);
    await noticeGone();
  });
});
