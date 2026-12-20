import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import { parseAnsi } from "@/lib/ansi";
import { splitLines } from "@/lib/blocks";
import { t } from "@/lib/i18n";
import type { JsonValue } from "@/lib/json";
import { useStatus } from "@/lib/status";
import { holdAskOfNote, holdHash, type HoldNote } from "@/lib/surface/hold";
import { askOfLift, liftDialog, readerBlocks } from "@/lib/surface/lift";
import { stripSgr } from "@/lib/surface/plain";
import type { Ask } from "@/lib/surface/surface";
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

// A tap on a permission or question card answers the dialog the CARD shows, never the one the pane's
// Surface carries now (collie-tq9). The card is drawn from the mirror and the ask rides the Surface: an
// old card `1. Yes` on the phone while the pane moved on to another dialog with a `1. Yes` row must post
// nothing and say the dialog changed. A live card still answers with one tap, in each channel.

const PANE_ID = fixtureAgents[0]!.paneId;
const screenOf = (name: string): string => stripSgr(readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", `${name}.txt`), "utf8"));

/** Two permissions with the same rows `1. Yes` and `3. No`: another command each. */
const PERM_A = screenOf("claude--permission-bash");
const PERM_B = PERM_A.replaceAll("fixture-fifo", "sample-pipe");
/** Two questions whose first two rows read `Yes` and `No`, as a permission's do: another question each. */
const QUESTION_A = screenOf("claude--v2-1-353-select-one-open--w120").replace("1. Red", "1. Yes").replace("2. Green", "2. No");
const QUESTION_B = QUESTION_A.replaceAll("Which color?", "Which shade?");

const PERM_YES = /^(1\s*)?Yes$/;
const QUESTION_YES = /Yes.*Red/;

/** The ask the bridge mints for a screen: its dialog lifted the way the bridge lifts a read. */
function askFor(text: string, id: string): Ask {
  const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(text)), "claude"));
  if (dialog === null) throw new Error("the fixture lifts no dialog");
  return askOfLift(dialog, id);
}

const HOLD_ID = "ask-0f0f0f0f0f0f0f";
/**
 * A hook hold that adopted the permission on `screen`: the note names the hash of that screen dialog
 * (`dialogHash`), the link between a screen card and the held call.
 */
function holdNoteFor(screenText: string): HoldNote {
  const base: HoldNote = {
    askId: HOLD_ID,
    state: "held",
    tool: "Bash",
    input: "mkfifo sample-pipe",
    agent: false,
    options: ["Yes", "No"],
    hash: holdHash("Bash", "mkfifo sample-pipe", ["Yes", "No"]),
    adopted: true,
    since: 1,
  };
  return Object.assign(base, { dialogHash: askFor(screenText, "ask-0000000000000000").hash });
}

interface Posted {
  readonly path: string;
  readonly body: JsonValue;
}

interface World {
  /** The screen the card was drawn from (the phone's mirror). */
  readonly card: string;
  /** The screen the pane shows now: what the bridge's fresh read and the guarded route see. */
  readonly live: string;
  /** The ask the pane's Surface carries. */
  readonly ask: Ask;
  /** The hold note, for a hook-held ask. */
  readonly hold?: HoldNote;
  /** The Surface's revision, against the card's revision 1. */
  readonly surfaceRevision?: number | undefined;
}

function StatusLine() {
  const status = useStatus();
  return <div data-testid="status">{status?.text ?? ""}</div>;
}

function mount(world: World) {
  const answers: Posted[] = [];
  const prepares: Posted[] = [];
  const keys: string[][] = [];
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId: PANE_ID, text: world.live, truncated: false, revision: 2 })),
    http.post(/\/api\/pane\/[^/]+\/keys$/, async ({ request }) => {
      // SAFETY: `sendKeys` in lib/api.ts is the only caller and posts `{ keys, expected_prompt? }`.
      const body = (await request.json()) as { keys: string[] };
      keys.push(body.keys);
      return HttpResponse.json({ ok: true });
    }),
    http.post(/\/api\/send$/, async ({ request }) => {
      // SAFETY: the phone's own JSON.stringify body is JSON, a JsonValue.
      prepares.push({ path: "/api/send", body: (await request.json()) as JsonValue });
      // A fresh read: a keys ask for the screen now, or the hold's ask while a hook holds the pane.
      const ask = world.hold === undefined ? askFor(world.live, "ask-0c0c0c0c0c0c0c") : world.ask;
      return HttpResponse.json({ offers: [], surface: { revision: 0, turn: "unknown", modal: { ask }, composer: "unknown" } });
    }),
    http.post(/\/api\/ask\/[^/]+$/, async ({ request }) => {
      const path = decodeURIComponent(new URL(request.url).pathname);
      // SAFETY: as above.
      answers.push({ path, body: (await request.json()) as JsonValue });
      const channel = world.hold === undefined ? "keys" : "hook";
      return HttpResponse.json({ receipt: { askId: path.split("/").at(-1), outcome: "sent", keys: [], channel } });
    }),
  );
  const agent: AgentView = {
    ...fixtureAgents[0]!,
    sendProtocol: true,
    ...(world.hold === undefined ? {} : { hold: world.hold }),
    surface: { revision: world.surfaceRevision ?? 1, turn: "idle", modal: { ask: world.ask }, composer: "unknown" },
  };
  const router = createMemoryRouter([
    {
      path: "/",
      element: withHeaderHost(
        <>
          <StatusLine />
          <AgentChat paneId={PANE_ID} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={world.card} revision={1} onBack={vi.fn()} onSelect={vi.fn()} />
        </>,
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  return { answers, prepares, keys };
}

/** Tap `Yes` on the screen card: the last match, as a hold card beside it has a `Yes` too. */
async function tapYes(name: RegExp) {
  const buttons = await screen.findAllByRole("button", { name });
  const yes = buttons.at(-1)!;
  await waitFor(() => expect(yes).toBeEnabled());
  await userEvent.click(yes);
}

/** The words the person reads after a tap that sent nothing. */
async function saysChanged(words: string) {
  await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(words));
}

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

describe("AgentChat: an old card never answers the dialog that took its place (collie-tq9)", () => {
  it("the fixtures are four dialogs with four hashes, and the same Yes on row 1", () => {
    const asks = [PERM_A, PERM_B, QUESTION_A, QUESTION_B].map((s, i) => askFor(s, `ask-${String(i)}`));
    expect(new Set(asks.map((a) => a.hash)).size).toBe(4);
    expect(asks.map((a) => a.options[0]!.label)).toEqual(["Yes", "Yes", "Yes", "Yes"]);
    expect(asks.map((a) => a.kind)).toEqual(["permission", "permission", "question", "question"]);
  });

  describe("keys channel: the Surface carries the keys ask of the dialog on the screen now", () => {
    it.each([
      ["an old permission, another permission now", PERM_A, PERM_B, PERM_YES],
      ["an old question, a permission now", QUESTION_A, PERM_A, QUESTION_YES],
      ["an old permission, a question now", PERM_A, QUESTION_A, PERM_YES],
      ["an old question, another question now", QUESTION_A, QUESTION_B, QUESTION_YES],
    ])("%s: the tap posts nothing and says the dialog changed", async (_, card, live, yes) => {
      const sent = mount({ card, live, ask: askFor(live, "ask-0a0a0a0a0a0a0a") });
      await tapYes(yes);
      await saysChanged(t("chat.status.askChanged"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it.each([
      ["a permission", PERM_A, PERM_YES],
      ["a question", QUESTION_A, QUESTION_YES],
    ])("a live %s answers with one tap, with no extra read", async (_, live, yes) => {
      const ask = askFor(live, "ask-0a0a0a0a0a0a0a");
      const sent = mount({ card: live, live, ask });
      await tapYes(yes);
      await waitFor(() => expect(sent.answers).toEqual([{ path: `/api/ask/${ask.id}`, body: { pane: PANE_ID, hash: ask.hash, optionId: "1", origin: "person_tap" } }]));
      await saysChanged(t("chat.status.sent"));
      expect(sent.prepares).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it.each([
      ["a permission", PERM_A, PERM_YES],
      ["a question", QUESTION_A, QUESTION_YES],
    ])("a live %s still answers with one tap when the Surface revision moved and the dialog did not", async (_, live, yes) => {
      // The bridge read the same dialog again under a newer revision and another id: the hash is the same.
      const ask = askFor(live, "ask-0b0b0b0b0b0b0b");
      const sent = mount({ card: live, live, ask, surfaceRevision: 9 });
      await tapYes(yes);
      await waitFor(() => expect(sent.answers).toEqual([{ path: `/api/ask/${ask.id}`, body: { pane: PANE_ID, hash: ask.hash, optionId: "1", origin: "person_tap" } }]));
      await saysChanged(t("chat.status.sent"));
      expect(sent.keys).toEqual([]);
    });
  });

  describe("hook channel: the Surface carries a hook-held permission whose hold adopted the dialog on the screen now", () => {
    it("an old permission, another permission held now: the tap posts nothing and says the card is not the held request", async () => {
      const hold = holdNoteFor(PERM_B);
      const sent = mount({ card: PERM_A, live: PERM_B, ask: holdAskOfNote(hold), hold });
      await tapYes(PERM_YES);
      await saysChanged(t("chat.hold.cardMismatch"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it("an old question, a permission held now: the guarded route reads the screen, posts nothing and says the screen changed", async () => {
      const hold = holdNoteFor(PERM_A);
      const sent = mount({ card: QUESTION_A, live: PERM_A, ask: holdAskOfNote(hold), hold });
      await tapYes(QUESTION_YES);
      await saysChanged(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it("a hold note with no dialog hash (an older bridge): a screen card sends nothing, the hold card stays the way", async () => {
      const hold: HoldNote = { ...holdNoteFor(PERM_A) };
      Reflect.deleteProperty(hold, "dialogHash");
      const sent = mount({ card: PERM_A, live: PERM_A, ask: holdAskOfNote(hold), hold });
      await tapYes(PERM_YES);
      await saysChanged(t("chat.hold.cardMismatch"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it.each([
      ["", undefined],
      [", the Surface revision moved", 9],
    ])("a live permission the hold adopted answers the hook with one tap%s", async (_, surfaceRevision) => {
      const hold = holdNoteFor(PERM_B);
      const sent = mount({ card: PERM_B, live: PERM_B, ask: holdAskOfNote(hold), hold, surfaceRevision });
      await tapYes(PERM_YES);
      await waitFor(() => expect(sent.answers).toEqual([{ path: `/api/ask/${HOLD_ID}`, body: { pane: PANE_ID, hash: hold.hash, optionId: "1", origin: "person_tap" } }]));
      await saysChanged(t("chat.status.sent"));
      expect(sent.keys).toEqual([]);
    });
  });
});
