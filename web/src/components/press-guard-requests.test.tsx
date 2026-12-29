import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { stripSgr } from "@/lib/surface/plain";
import type { Ask } from "@/lib/surface/surface";
import type { AgentView } from "@/lib/types";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { server } from "@/test/setup";
import { AgentChat } from "./agent-chat";

// covers: web/src/components/agent-chat.tsx
// covers: web/src/components/prompt-select-block.tsx
// covers: web/src/hooks/use-kept-focus.ts

// Two permissions in a row, in the whole chat: which request a tap or a key answers (collie-81h, F26 and F27).

// No poll runs here, so the pane is pinned live; the gating has its own suites.
vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const PERM = stripSgr(readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", "claude--permission-bash.txt"), "utf8"));
const OTHER = PERM.replaceAll("mkfifo fixture-fifo", "mkfifo another-fifo");
if (OTHER === PERM) throw new Error("the fixture lost its command");
const PANE_ID = fixtureAgents[0]!.paneId;

/** What the bridge says of the pane: its rows, and the id of the ask it reads there, none while it has minted none. */
interface Shown {
  text: string;
  askId: string | undefined;
}
const [A, B] = ["ask-0a0a0a0a0a0a0a", "ask-1234567890abcd"];

/** The chat over a permission of the keys channel. `poll` draws the next answer of the bridge; `answered` lists the
 *  requests the phone posted to; `gate`, when set, keeps every post waiting. */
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
    http.post(/\/api\/pane\/[^/]+\/keys$/, () => {
      answered.push("keys");
      return HttpResponse.json({ ok: true });
    }),
  );
  function Chat() {
    const [{ text, askId }, setShown] = useState(first);
    set = setShown;
    const ask: Ask = { id: askId ?? "", kind: "permission", options: ["Yes", "No"].map((label, i) => ({ id: String(i + 1), label })), channel: "keys", hash: "00000000000000" };
    const modal = askId === undefined ? "unknown" : { ask };
    const agent: AgentView = { ...fixtureAgents[0]!, agent: "claude", sendProtocol: true, surface: { revision: 1, turn: "idle", modal, composer: "unknown" } };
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

describe("a permission with an ask of the keys channel is its request (F27)", () => {
  /** Hold Yes under `first`, draw `second`, let go. */
  async function heldAcross(first: Shown, second: Shown): Promise<string[]> {
    const user = userEvent.setup();
    const { answered, poll } = chat(first);
    await user.pointer({ keys: "[MouseLeft>]", target: await yes() });
    poll(second);
    await user.pointer({ keys: "[/MouseLeft]", target: await yes() });
    await settle();
    return answered;
  }

  it("held on request A, let go on request B with the same command: B is not answered", async () => {
    expect(await heldAcross({ text: PERM, askId: A }, { text: PERM, askId: B })).toEqual([]);
  });

  it("control: the same request drawn again, and a dialog whose request got its id under the finger, are answered", async () => {
    expect(await heldAcross({ text: PERM, askId: A }, { text: PERM, askId: A })).toEqual([A]);
    cleanup();
    expect(await heldAcross({ text: PERM, askId: undefined }, { text: PERM, askId: A })).toEqual([A]);
  });
});
