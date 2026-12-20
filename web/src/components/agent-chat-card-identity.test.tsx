import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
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
// nothing. Before the Answer goes, the phone reads the pane again and requires the card's own dialog
// there, through the same pipeline that drew the card (lib/dialog-guard.ts), then posts under the ask
// id it already held; the bridge checks that id against its own read. No row hash crosses pipelines,
// so a live card answers under a masked mirror, a hold note with no dialog hash and a plan cut to a
// short pane. The comparison is the commit one, every row of the dialog: a pointer moved at the desk
// refuses the first tap, and the tap on the redrawn card answers.

const PANE_ID = fixtureAgents[0]!.paneId;
const screenOf = (name: string): string => stripSgr(readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", `${name}.txt`), "utf8"));

/** Two permissions with the same rows `1. Yes` and `3. No`: another command each. */
const PERM_A = screenOf("claude--permission-bash");
const PERM_B = PERM_A.replaceAll("fixture-fifo", "sample-pipe");
/** Two questions whose first two rows read `Yes` and `No`, as a permission's do: another question each. */
const QUESTION_A = screenOf("claude--v2-1-353-select-one-open--w120").replace("1. Red", "1. Yes").replace("2. Green", "2. No");
const QUESTION_B = QUESTION_A.replaceAll("Which color?", "Which shade?");
/** Permission A with the pointer moved from `1. Yes` to `3. No` at the desk: the same dialog, redrawn. */
const PERM_A_MOVED = PERM_A.replace(" \u276f 1. Yes", "   1. Yes").replace("   3. No", " \u276f 3. No");
/** Permission A with another command in its subject only: every row from the question down reads the same. */
const PERM_A_OTHER_SUBJECT = PERM_A.replace("   mkfifo fixture-fifo", "   mkfifo sample-pipe");
/** A permission whose command carries a value the lead masks: the member's raw screen and the lead's mirror. */
const PERM_RAW = PERM_A.replaceAll("mkfifo fixture-fifo", "PGPASSWORD=exampleA psql -h db.sample.test");
const PERM_MASKED = PERM_A.replaceAll("mkfifo fixture-fifo", "PGPASSWORD=******** psql -h db.sample.test");
/** A plan approval captured in an 82-column, 30-row tmux pane, and the 30 rows the bridge's viewport reads. */
const PLAN = screenOf("claude-lab--plan-approval--w82--h30");
const PLAN_VIEWPORT = PLAN.split("\n").slice(-30).join("\n");
/** The same plan with one bullet revised: the plan body changed, every row of its question reads the same. */
const PLAN_REVISED = PLAN.replace("Append one new short sentence", "Delete the last short sentence");
/** A Codex exec approval, and the same approval naming another file in its command row only: the labels read the same. */
const CODEX_APPROVAL = screenOf("codex--approval-exec");
const CODEX_APPROVAL_OTHER = CODEX_APPROVAL.replace("$ touch /tmp/collie-codex-probe.txt", "$ touch /tmp/collie-codex-other.txt");
/** A Codex question, and the same question whose first option says something else under the same label. */
const CODEX_QUESTION = screenOf("codex--ask-fruit");
const CODEX_QUESTION_OTHER = CODEX_QUESTION.replace("Choose a crisp, sweet apple.", "Choose the whole basket.    ");
/** A heredoc whose first content row reads as the dialog's own question, the row under it naming another room. */
const heredocOf = (room: string): string =>
  PERM_A.replace("   mkfifo fixture-fifo\r\n   Create a named pipe (FIFO)", `   cat <<'EOF' > rooms.txt\r\n   Do you want to proceed?\r\n   ${room}\r\n   EOF\r\n   Write the room list`);
const HEREDOC_A = heredocOf("Room A");
const HEREDOC_B = heredocOf("Room B");
/** A file name with a one-character ellipsis and a year in brackets, the shape of a running row's timer. */
const reportOf = (year: string): string => PERM_A.replace("   mkfifo fixture-fifo\r\n", `   touch 'Report\u2026 (${year}).txt'\r\n`);
const REPORT_2025 = reportOf("2025");
const REPORT_2026 = reportOf("2026");

const PERM_YES = /^(1\s*)?Yes$/;
const QUESTION_YES = /Yes.*Red/;
const PLAN_YES = /Yes, manually approve edits/;
const CODEX_YES = /Yes, proceed/;
const CODEX_APPLE = /Apple/;

/** The ask the bridge mints for a screen: its dialog lifted the way the bridge lifts a read. */
function askFor(text: string, id: string, harness = "claude"): Ask {
  const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(text)), harness));
  if (dialog === null) throw new Error("the fixture lifts no dialog");
  return askOfLift(dialog, id);
}

const HOLD_ID = "ask-0f0f0f0f0f0f0f";
/** A hook hold that adopted the permission on the screen, as every bridge up to this one writes it: no dialog hash. */
function holdNote(input: string): HoldNote {
  return {
    askId: HOLD_ID,
    state: "held",
    tool: "Bash",
    input,
    agent: false,
    options: ["Yes", "No"],
    hash: holdHash("Bash", input, ["Yes", "No"]),
    adopted: true,
    since: 1,
  };
}

interface Posted {
  readonly path: string;
  readonly body: JsonValue;
}

interface World {
  /** The screen the card was drawn from (the phone's mirror). */
  readonly card: string;
  /** The screen the pane shows now: what the phone's fresh read sees. */
  readonly live: string;
  /** The ask the pane's Surface carries. */
  readonly ask: Ask;
  /** The hold note, for a hook-held ask. */
  readonly hold?: HoldNote;
  /** The Surface's revision, against the card's revision 1. */
  readonly surfaceRevision?: number | undefined;
  /** The harness the pane runs, `claude` when not given. */
  readonly harness?: string;
}

function StatusLine() {
  const status = useStatus();
  return <div data-testid="status">{status?.text ?? ""}</div>;
}

/** Puts another screen under the mounted card, as the next poll of the mirror does. */
interface Redraw {
  to: (text: string) => void;
}

function mount(world: World) {
  const redraw: Redraw = { to: () => {} };
  const answers: Posted[] = [];
  const prepares: Posted[] = [];
  const keys: string[][] = [];
  const reads = { count: 0 };
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () => {
      reads.count += 1;
      return HttpResponse.json({ paneId: PANE_ID, text: world.live, truncated: false, revision: 2 });
    }),
    http.post(/\/api\/pane\/[^/]+\/keys$/, async ({ request }) => {
      // SAFETY: `sendKeys` in lib/api.ts is the only caller and posts `{ keys, expected_prompt? }`.
      const body = (await request.json()) as { keys: string[] };
      keys.push(body.keys);
      return HttpResponse.json({ ok: true });
    }),
    http.post(/\/api\/send$/, async ({ request }) => {
      // SAFETY: the phone's own JSON.stringify body is JSON, a JsonValue.
      prepares.push({ path: "/api/send", body: (await request.json()) as JsonValue });
      return HttpResponse.json({ offers: [], surface: { revision: 0, turn: "unknown", modal: { ask: world.ask }, composer: "unknown" } });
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
    agent: world.harness ?? "claude",
    sendProtocol: true,
    surface: { revision: world.surfaceRevision ?? 1, turn: "idle", modal: { ask: world.ask }, composer: "unknown" },
  };
  if (world.hold !== undefined) agent.hold = world.hold;
  /** The chat over a mirror that a poll can redraw: `redraw.to` hands it the next screen under the next revision. */
  function Mirror() {
    const [shown, setShown] = useState({ text: world.card, revision: 1 });
    redraw.to = (text) => setShown((now) => ({ text, revision: now.revision + 1 }));
    return <AgentChat paneId={PANE_ID} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={shown.text} revision={shown.revision} onBack={vi.fn()} onSelect={vi.fn()} />;
  }
  const router = createMemoryRouter([
    {
      path: "/",
      element: withHeaderHost(
        <>
          <StatusLine />
          <Mirror />
        </>,
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  return { answers, prepares, keys, reads, redraw: (text: string) => act(() => redraw.to(text)) };
}

/** Tap `Yes` on the screen card: the last match, as a hold card beside it has a `Yes` too. */
async function tapYes(name: RegExp) {
  const buttons = await screen.findAllByRole("button", { name });
  const yes = buttons.at(-1)!;
  await waitFor(() => expect(yes).toBeEnabled());
  await userEvent.click(yes);
}

/** Close the exit a refused tap opened in place of the card (lib/answer-exit.ts): the card is back. */
async function closeExit() {
  await userEvent.click(await screen.findByRole("button", { name: t("answerExit.closeAria") }));
}

/** The words the person reads after a tap. */
async function says(words: string) {
  await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(words));
}

/** A live tap: one Answer under the ask the phone held, one fresh read of the pane, no prepare, no key. */
async function answeredOnce(sent: ReturnType<typeof mount>, id: string, hash: string) {
  await waitFor(() => expect(sent.answers).toEqual([{ path: `/api/ask/${id}`, body: { pane: PANE_ID, hash, optionId: "1", origin: "person_tap" } }]));
  await says(t("chat.status.sent"));
  expect(sent.reads.count).toBe(1);
  expect(sent.prepares).toEqual([]);
  expect(sent.keys).toEqual([]);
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
    ])("%s: the tap posts nothing and says the menu changed", async (_, card, live, yes) => {
      const sent = mount({ card, live, ask: askFor(live, "ask-0a0a0a0a0a0a0a") });
      await tapYes(yes);
      await says(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it.each([
      ["a permission", PERM_A, PERM_YES, undefined],
      ["a question", QUESTION_A, QUESTION_YES, undefined],
      ["a permission, the Surface revision moved", PERM_A, PERM_YES, 9],
      ["a question, the Surface revision moved", QUESTION_A, QUESTION_YES, 9],
    ])("a live %s answers with one tap and one fresh read", async (_, live, yes, surfaceRevision) => {
      const ask = askFor(live, "ask-0b0b0b0b0b0b0b");
      const sent = mount({ card: live, live, ask, surfaceRevision });
      await tapYes(yes);
      await answeredOnce(sent, ask.id, ask.hash);
    });

    it("an old permission, the same rows from the question down under another command now: the tap posts nothing", async () => {
      expect(PERM_A_OTHER_SUBJECT).not.toBe(PERM_A);
      const sent = mount({ card: PERM_A, live: PERM_A_OTHER_SUBJECT, ask: askFor(PERM_A_OTHER_SUBJECT, "ask-0a0a0a0a0a0a0a") });
      await tapYes(PERM_YES);
      await says(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it("a live permission whose pointer moved at the desk: the first tap posts nothing, a tap on the redrawn card answers", async () => {
      expect(PERM_A_MOVED).not.toBe(PERM_A);
      const ask = askFor(PERM_A_MOVED, "ask-0b0b0b0b0b0b0b");
      const sent = mount({ card: PERM_A, live: PERM_A_MOVED, ask });
      await tapYes(PERM_YES);
      await says(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      sent.redraw(PERM_A_MOVED);
      await closeExit();
      await tapYes(PERM_YES);
      await waitFor(() => expect(sent.answers).toEqual([{ path: `/api/ask/${ask.id}`, body: { pane: PANE_ID, hash: ask.hash, optionId: "1", origin: "person_tap" } }]));
      await says(t("chat.status.sent"));
      expect(sent.reads.count).toBe(2);
      expect(sent.keys).toEqual([]);
    });

    it.each([
      ["a Codex approval, another command under the same labels now", CODEX_APPROVAL, CODEX_APPROVAL_OTHER, CODEX_YES, "codex"],
      ["a Codex question, its first option described otherwise now", CODEX_QUESTION, CODEX_QUESTION_OTHER, CODEX_APPLE, "codex"],
      ["a plan, one bullet of its body revised now", PLAN, PLAN_REVISED, PLAN_YES, "claude"],
      ["a heredoc whose first row reads as the question, Room A, Room B now", HEREDOC_A, HEREDOC_B, PERM_YES, "claude"],
      ["a file Report\u2026 (2025), Report\u2026 (2026) now", REPORT_2025, REPORT_2026, PERM_YES, "claude"],
    ])("an old card, %s: the tap posts nothing and says the menu changed", async (_, card, live, yes, harness) => {
      expect(live).not.toBe(card);
      const ask = askFor(live, "ask-0c0c0c0c0c0c0c", harness);
      expect(ask.options[0]!.label).toBe(askFor(card, "ask-x", harness).options[0]!.label);
      const sent = mount({ card, live, ask, harness });
      await tapYes(yes);
      await says(t("chat.status.menuChanged"));
      expect(sent.reads.count).toBe(1);
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it("a live permission under a lead-masked mirror answers under the member's ask, whose hash is of the raw screen", async () => {
      const ask = askFor(PERM_RAW, "ask-0d0d0d0d0d0d0d");
      expect(ask.hash).not.toBe(askFor(PERM_MASKED, "ask-x").hash);
      const sent = mount({ card: PERM_MASKED, live: PERM_MASKED, ask });
      await tapYes(PERM_YES);
      await answeredOnce(sent, ask.id, ask.hash);
    });

    it("a live plan in a short tmux pane answers under the ask the bridge minted from its 30-row viewport", async () => {
      const ask = Object.assign(askFor(PLAN, "ask-0e0e0e0e0e0e0e"), { hash: askFor(PLAN_VIEWPORT, "ask-y").hash });
      const sent = mount({ card: PLAN, live: PLAN, ask });
      await tapYes(PLAN_YES);
      await waitFor(() => expect(sent.answers).toHaveLength(1));
      expect(sent.answers[0]!.path).toBe(`/api/ask/${ask.id}`);
      await says(t("chat.status.sent"));
      expect(sent.reads.count).toBe(1);
      expect(sent.keys).toEqual([]);
    });
  });

  describe("hook channel: the Surface carries a hook-held permission whose hold adopted the dialog on the screen", () => {
    it("an old permission, another permission held now: the tap posts nothing and says the menu changed", async () => {
      const hold = holdNote("mkfifo sample-pipe");
      const sent = mount({ card: PERM_A, live: PERM_B, ask: holdAskOfNote(hold), hold });
      await tapYes(PERM_YES);
      await says(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it("an old question, a permission held now: the guarded route reads the screen, posts nothing and says the menu changed", async () => {
      const hold = holdNote("mkfifo fixture-fifo");
      const sent = mount({ card: QUESTION_A, live: PERM_A, ask: holdAskOfNote(hold), hold });
      await tapYes(QUESTION_YES);
      await says(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      expect(sent.keys).toEqual([]);
    });

    it("a live permission the hold adopted, its pointer moved at the desk: the first tap posts nothing, a tap on the redrawn card answers the hook", async () => {
      const hold = holdNote("mkfifo fixture-fifo");
      const sent = mount({ card: PERM_A, live: PERM_A_MOVED, ask: holdAskOfNote(hold), hold });
      await tapYes(PERM_YES);
      await says(t("chat.status.menuChanged"));
      expect(sent.answers).toEqual([]);
      sent.redraw(PERM_A_MOVED);
      await closeExit();
      await tapYes(PERM_YES);
      await waitFor(() => expect(sent.answers).toEqual([{ path: `/api/ask/${HOLD_ID}`, body: { pane: PANE_ID, hash: hold.hash, optionId: "1", origin: "person_tap" } }]));
      await says(t("chat.status.sent"));
      expect(sent.reads.count).toBe(2);
      expect(sent.keys).toEqual([]);
    });

    it.each([
      ["", undefined],
      [", the Surface revision moved", 9],
    ])("a live permission the hold adopted, its note with no dialog hash, answers the hook with one tap%s", async (_, surfaceRevision) => {
      const hold = holdNote("mkfifo sample-pipe");
      expect(Object.keys(hold)).not.toContain("dialogHash");
      const sent = mount({ card: PERM_B, live: PERM_B, ask: holdAskOfNote(hold), hold, surfaceRevision });
      await tapYes(PERM_YES);
      await answeredOnce(sent, HOLD_ID, hold.hash);
    });
  });
});
