import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { parseAnsi } from "@/lib/ansi";
import { splitLines } from "@/lib/blocks";
import { holdAskOfNote, holdHash, type HoldNote } from "@/lib/surface/hold";
import { askOfLift, liftDialog, readerBlocks } from "@/lib/surface/lift";
import { stripSgr } from "@/lib/surface/plain";
import type { Ask } from "@/lib/surface/surface";
import type { AgentView } from "@/lib/types";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { server } from "@/test/setup";
import { AgentChat } from "./agent-chat";

// covers: web/src/components/agent-chat.tsx
// covers: web/src/components/prompt-select-block.tsx
// covers: web/src/components/card-dock.tsx
// covers: web/src/lib/surface/hold.ts
// covers: web/src/hooks/use-kept-focus.ts

// In the whole chat, which request a tap or a key answers when the bridge's next answer comes in the middle of it
// (collie-81h): two permissions in a row (F26, F7), and one dialog whose ask changes under the finger (F9 to F11).

// No poll runs here, so the pane is pinned live; the gating has its own suites.
vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const pane = (name: string): string => stripSgr(readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", `${name}.txt`), "utf8"));
/** `text` with `from` replaced, and an error when it is not there: a pair that does not differ proves nothing. */
function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`the fixture lost "${from}"`);
  return text.replaceAll(from, to);
}
const PERM = pane("claude--permission-bash");
const OTHER = swap(PERM, "mkfifo fixture-fifo", "mkfifo another-fifo");
const PANE_ID = fixtureAgents[0]!.paneId;

/** What the bridge says of the pane: its rows, the id of the ask it reads there, none when its read of the screen
 *  failed, and the note of a hook that holds the request. */
interface Shown {
  text: string;
  askId: string | undefined;
  hold?: HoldNote;
}
const [A, B] = ["ask-0a0a0a0a0a0a0a", "ask-1234567890abcd"];

/** The ask the bridge mints for a screen: its dialog lifted the way the bridge lifts a read. */
function askOn(text: string, id: string): Ask {
  const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(text)), "claude"));
  if (dialog === null) throw new Error("the fixture lifts no dialog");
  return askOfLift(dialog, id);
}

/** The note of a hook that holds the permission of PERM and took the dialog on screen as its own. */
const noteOf = (askId: string): HoldNote => ({
  askId,
  state: "held",
  tool: "Bash",
  input: "mkfifo fixture-fifo",
  agent: false,
  options: ["Yes", "No"],
  hash: holdHash("Bash", "mkfifo fixture-fifo", ["Yes", "No"]),
  adopted: true,
  since: 1,
});

/** The chat over a dialog. `poll` draws the next answer of the bridge; `answered` lists the
 *  requests the phone posted to, `keys:` and the keys for a plain key press; `gate`, when set, keeps every post waiting. */
function chat(first: Shown, gate?: Promise<void>) {
  const answered: string[] = [];
  let shown = first;
  let set: (next: Shown) => void = () => undefined;
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId: PANE_ID, text: shown.text, truncated: false, revision: 1 })),
    http.post(/\/api\/ask\/[^/]+$/, async ({ request }) => {
      const id = new URL(request.url).pathname.split("/").at(-1)!;
      answered.push(id);
      await gate;
      return HttpResponse.json({ receipt: { askId: id, outcome: "sent", keys: ["1"], channel: "keys" } });
    }),
    http.post(/\/api\/pane\/[^/]+\/keys$/, async ({ request }) => {
      // SAFETY: the app's own `sendKeys` is the only caller of this route, and it posts `keys`.
      const { keys } = (await request.json()) as { keys: string[] };
      answered.push(`keys:${keys.join("+")}`);
      return HttpResponse.json({ ok: true });
    }),
  );
  function Chat() {
    const [{ text, askId, hold }, setShown] = useState(first);
    set = setShown;
    const ask = hold !== undefined && hold.askId === askId ? holdAskOfNote(hold) : askOn(text, askId ?? "");
    const modal = askId === undefined ? "unknown" : { ask };
    const agent: AgentView = { ...fixtureAgents[0]!, agent: "claude", sendProtocol: true, hold, surface: { revision: 1, turn: "idle", modal, composer: "unknown" } };
    return <AgentChat paneId={PANE_ID} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={text} revision={1} onBack={vi.fn()} onSelect={vi.fn()} />;
  }
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: withHeaderHost(<Chat />) }])} />);
  return {
    answered,
    poll: (next: Shown) => {
      shown = next;
      act(() => set(next));
    },
  };
}

const yes = async (): Promise<HTMLElement> => (await screen.findAllByRole("button", { name: /^(1\s*)?Yes$/ })).at(-1)!;
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 50)));

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(cleanup);

describe("Enter on one permission never answers the next (F26)", () => {
  it("Yes on A, B drawn while the send is pending, the send done: a second Enter posts nothing", async () => {
    let done = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      done = resolve;
    });
    const user = userEvent.setup();
    const { answered, poll } = chat({ text: PERM, askId: A }, gate);
    const button = await yes();
    act(() => button.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(answered).toEqual([A]));
    expect(button).toBeDisabled();
    // What a browser does with a focused button that went off. jsdom leaves the focus on it, and blurs no button that is off.
    act(() => {
      button.removeAttribute("disabled");
      button.blur();
      button.setAttribute("disabled", "");
    });
    poll({ text: OTHER, askId: B });
    act(() => done());
    await waitFor(async () => expect(await yes()).toBeEnabled());
    await settle();
    await user.keyboard("{Enter}");
    await settle();
    expect(answered).toEqual([A]);
  });
});

describe("the bridge's next answer comes while the finger is down (F7, F9, F10, F11)", () => {
  /** Hold `target()` under `first`, draw `second`, let go where the finger is. What the phone sent, and whether the
   *  button still had the focus when the finger lifted. */
  async function heldAcross(first: Shown, second: Shown, target: () => Promise<HTMLElement>) {
    const user = userEvent.setup();
    const { answered, poll } = chat(first);
    const pressed = await target();
    // A button that is off makes no click: nothing sent would then prove nothing.
    expect(pressed).toBeEnabled();
    await user.pointer({ keys: "[MouseLeft>]", target: pressed });
    expect(pressed).toHaveFocus();
    poll(second);
    const released = await target();
    expect(released).toBeEnabled();
    const kept = document.activeElement === released;
    await user.pointer({ keys: "[/MouseLeft]", target: released });
    await settle();
    return { answered, kept };
  }

  it("F7: one missed screen read, and the hold goes from request A to request B with the same command: nothing is posted", async () => {
    const { answered } = await heldAcross({ text: PERM, askId: undefined, hold: noteOf(A) }, { text: PERM, askId: B, hold: noteOf(B) }, yes);
    expect(answered).toEqual([]);
  });

  it("control: one missed screen read, and the hold is still request A's: it is answered", async () => {
    const { answered } = await heldAcross({ text: PERM, askId: undefined, hold: noteOf(A) }, { text: PERM, askId: A, hold: noteOf(A) }, yes);
    expect(answered).toEqual([A]);
  });

  it("F9: a hook takes the permission on screen as its own: one post, to its request", async () => {
    const { answered } = await heldAcross({ text: PERM, askId: A }, { text: PERM, askId: B, hold: noteOf(B) }, yes);
    expect(answered).toEqual([B]);
  });

  it("F10: one missed screen read over an unchanged question: one write", async () => {
    const FRUIT = pane("claude--v2-1-339-select-one--w120");
    const apple = async (): Promise<HTMLElement> => (await screen.findAllByRole("button", { name: /Apple/ })).at(-1)!;
    const { answered } = await heldAcross({ text: FRUIT, askId: A }, { text: FRUIT, askId: undefined }, apple);
    expect(answered).toEqual(["keys:1"]);
  });

  it("F11: a row of /resume grows a second older: one post, and the row keeps the focus", async () => {
    const at44 = pane("claude--menu-resume-picker--w120-first");
    const at45 = swap(at44, "44 seconds ago", "45 seconds ago");
    // The bridge reads another ask there, so its id is a new one.
    expect(askOn(at45, A).hash).not.toBe(askOn(at44, A).hash);
    const row = async (): Promise<HTMLElement> => (await screen.findAllByRole("button", { name: /Count to three/ })).at(-1)!;
    const { answered, kept } = await heldAcross({ text: at44, askId: A }, { text: at45, askId: B }, row);
    expect(kept).toBe(true);
    expect(answered).toEqual([B]);
  });
});
