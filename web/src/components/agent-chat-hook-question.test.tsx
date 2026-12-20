import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import { parseAnsi } from "@/lib/ansi";
import { splitLines } from "@/lib/blocks";
import { t } from "@/lib/i18n";
import { useStatus } from "@/lib/status";
import { holdAskOfNote, holdHash, type HoldNote } from "@/lib/surface/hold";
import { liftDialog, readerBlocks } from "@/lib/surface/lift";
import { stripSgr } from "@/lib/surface/plain";
import type { AgentView } from "@/lib/types";
import { server } from "@/test/setup";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

// This suite never polls first, so it pins the pane live; the gating has its own suites.
vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

// A hook holds permissions, never a question (profiles/claude.json `hold.screenOnly`). So when the phone shows
// a QUESTION while the pane's Surface carries a hook-held permission, the two are different dialogs: one of
// them is out of date. The tap must not become a decision for the held request, and must not be blocked by a
// hold that is gone: the guarded route reads the screen again and compares it with the card that was tapped.

const PANE_ID = fixtureAgents[0]!.paneId;
const screenOf = (name: string): string => stripSgr(readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", `${name}.txt`), "utf8"));
/** The captured question with `Yes` and `No` as its first two options, as a permission has them. */
const question = (state: string): string =>
  screenOf(`claude--v2-1-353-select-one-${state}--w120`).replace("1. Red", "1. Yes").replace("2. Green", "2. No");
const ON_FIELD = question("field-typed");
const ON_OPTION = question("open");
/** The same question after one `Up` from the field: `\u276f` on row 4, the text kept on row 5. */
const OFF_FIELD = ON_FIELD.replace("\u276f 5.", "  5.").replace("  4. Yellow", "\u276f 4. Yellow").replace("enter to submit \u00b7 ctrl+g to edit in Vim", "enter to select");
const PERMISSION = screenOf("claude--v2291-permission-bash-subagent");

/** The hash of the permission dialog an adopting hold names on its note (collie-tq9). */
const PERMISSION_HASH = liftDialog(readerBlocks(splitLines(parseAnsi(PERMISSION)), "claude"))!.hash;

const noteOf = (adopted: boolean): HoldNote => ({
  askId: "ask-0f0f0f0f0f0f0f",
  state: "held",
  tool: "Bash",
  input: "git status",
  agent: false,
  options: ["Yes", "No"],
  hash: holdHash("Bash", "git status", ["Yes", "No"]),
  adopted,
  ...(adopted ? { dialogHash: PERMISSION_HASH } : {}),
  since: 1,
});

function StatusLine() {
  const status = useStatus();
  return <div data-testid="status">{status?.text ?? ""}</div>;
}

/** Mount Chat on a card drawn from `card` while the pane itself shows `live`, with a hook ask on the Surface. */
function mount(card: string, live: string, note: HoldNote) {
  const answers: string[] = [];
  const keys: string[][] = [];
  let showing = live;
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId: PANE_ID, text: showing, truncated: false, revision: 2 })),
    http.post(/\/api\/pane\/[^/]+\/keys$/, async ({ request }) => {
      // SAFETY: `sendKeys` in lib/api.ts is the only caller and posts `{ keys, expected_prompt? }`.
      const body = (await request.json()) as { keys: string[] };
      keys.push(body.keys);
      if (showing === ON_FIELD && body.keys.join() === "Up") showing = OFF_FIELD;
      return HttpResponse.json({ ok: true });
    }),
    http.post(/\/api\/ask\/[^/]+$/, ({ request }) => {
      answers.push(decodeURIComponent(new URL(request.url).pathname));
      return HttpResponse.json({ receipt: { askId: note.askId, outcome: "sent", keys: [], channel: "hook", decision: "allow" } });
    }),
  );
  const agent: AgentView = {
    ...fixtureAgents[0]!,
    sendProtocol: true,
    hold: note,
    surface: { revision: 1, turn: "idle", modal: { ask: holdAskOfNote(note) }, composer: "unknown" },
  };
  const router = createMemoryRouter([
    {
      path: "/",
      element: withHeaderHost(
        <>
          <StatusLine />
          <AgentChat paneId={PANE_ID} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={card} revision={1} onBack={vi.fn()} onSelect={vi.fn()} />
        </>,
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  return { answers, keys };
}

/** Tap `Yes` on the card of the screen, by its description: the hold card beside it has a `Yes` too. */
async function tapYes(name: RegExp) {
  const yes = await screen.findByRole("button", { name });
  await waitFor(() => expect(yes).toBeEnabled());
  await userEvent.click(yes);
}
const QUESTION_YES = /Yes.*Red/;

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

describe("AgentChat: a question on the card, a hook-held permission on the Surface", () => {
  it.each([
    ["the pointer on its text row", ON_FIELD],
    ["the pointer on an option", ON_OPTION],
  ])("a frozen question with %s: a tap never answers the permission that took its place", async (_, card) => {
    const sent = mount(card, PERMISSION, noteOf(true));
    await tapYes(QUESTION_YES);
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(t("chat.status.menuChanged")));
    expect(sent.answers).toEqual([]);
    expect(sent.keys).toEqual([]);
  });

  it.each([
    ["the pointer on its text row", ON_FIELD, false, [["Up"], ["1", "Enter"]]],
    ["the pointer on an option", ON_OPTION, false, [["1", "Enter"]]],
    ["the pointer on its text row, the hold adopted", ON_FIELD, true, [["Up"], ["1", "Enter"]]],
    ["the pointer on an option, the hold adopted", ON_OPTION, true, [["1", "Enter"]]],
  ])("a live question with %s: a stale hold does not block the tap", async (_, live, adopted, keys) => {
    const sent = mount(live, live, noteOf(adopted));
    await tapYes(QUESTION_YES);
    await waitFor(() => expect(sent.keys).toEqual(keys));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(t("chat.status.sent")));
    expect(sent.answers).toEqual([]);
  });

  it("a permission card the hold took is still one Answer to the hook", async () => {
    const sent = mount(PERMISSION, PERMISSION, noteOf(true));
    const [yes] = (await screen.findAllByRole("button", { name: /Yes/ })).slice(-1);
    await userEvent.click(yes!);
    await waitFor(() => expect(sent.answers).toEqual([`/api/ask/${noteOf(true).askId}`]));
    expect(sent.keys).toEqual([]);
  });

  it("a permission card the hold did not take sends nothing", async () => {
    const sent = mount(PERMISSION, PERMISSION, noteOf(false));
    const [yes] = (await screen.findAllByRole("button", { name: /Yes/ })).slice(-1);
    await userEvent.click(yes!);
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(t("chat.hold.cardMismatch")));
    expect(sent.answers).toEqual([]);
    expect(sent.keys).toEqual([]);
  });
});
