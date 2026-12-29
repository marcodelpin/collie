import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState, type ReactElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { HILL_IDLE } from "@/hooks/use-hill-answer";
import { parseAnsi } from "@/lib/ansi";
import { splitLines, type Block, type MultiSelectModel, type StyledLine } from "@/lib/blocks";
import { holdAskOfNote, holdHash, type HoldNote } from "@/lib/surface/hold";
import { readerBlocks } from "@/lib/surface/lift";
import { stripSgr } from "@/lib/surface/plain";
import type { AgentView } from "@/lib/types";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { collieCard } from "@/test/hill-fixtures";
import { server } from "@/test/setup";
import { AgentChat } from "./agent-chat";
import { MenuBlock } from "./menu-block";
import { MultiSelectBlock } from "./multi-select-block";
import { PromptSelectBlock } from "./prompt-select-block";
import { ChatApprovalCard } from "./session-trick-card";
import { UnreadDialogBlock } from "./unread-dialog-block";

// covers: web/src/lib/harness/prompt-model.ts
// covers: web/src/lib/harness/multi-select-model.ts
// covers: web/src/lib/harness/menu-model.ts
// covers: web/src/components/unread-dialog-block.tsx
// covers: web/src/components/session-trick-card.tsx

// What "the same dialog" is for the control a person holds (collie-81h, F12 and F17 to F25). Beside each
// change that must stop a tap stands the ordinary redraw that must not.

// The F12 case never polls first, so it pins the pane live; the gating has its own suites.
vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const styled = (name: string): string => readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", `${name}.txt`), "utf8");
const pane = (name: string): string => stripSgr(styled(name));

type Card<K extends Block["kind"]> = Extract<Block, { kind: K }>;
function cardOf<K extends Block["kind"]>(text: string, kind: K, harness = "claude"): Card<K> {
  const block = readerBlocks(splitLines(parseAnsi(text)), harness).find((b) => b.kind === kind);
  if (block === undefined) throw new Error(`the fixture lifts no ${kind} card`);
  // SAFETY: the find above matched this kind.
  return block as Card<K>;
}
/** `text` with `from` replaced, and an error when it is not there: a pair that does not differ proves nothing. */
function swap(text: string, from: string | RegExp, to: string): string {
  const out = from instanceof RegExp ? text.replace(from, to) : text.replaceAll(from, to);
  if (out === text) throw new Error(`the fixture does not hold ${String(from)}`);
  return out;
}

const button = (name: RegExp | string): HTMLElement => screen.getByRole("button", { name });

/** Hold `target()` on the first card, draw the second, let go where the finger is. */
async function pressAcross(first: ReactElement, second: ReactElement, target: () => HTMLElement): Promise<void> {
  const user = userEvent.setup();
  const { rerender } = render(first);
  await user.pointer({ keys: "[MouseLeft>]", target: target() });
  act(() => rerender(second));
  await user.pointer({ keys: "[/MouseLeft]", target: target() });
}

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(cleanup);

describe("a permission a hook holds is its request (F12)", () => {
  const PERM = pane("claude--permission-bash");
  const PANE_ID = fixtureAgents[0]!.paneId;
  const note = (askId: string, over: Partial<HoldNote> = {}): HoldNote => ({
    askId,
    state: "held",
    tool: "Bash",
    input: "mkfifo fixture-fifo",
    agent: false,
    options: ["Yes", "No"],
    hash: holdHash("Bash", "mkfifo fixture-fifo", ["Yes", "No"]),
    adopted: true,
    since: 1,
    ...over,
  });
  const [REQUEST_A, REQUEST_B] = ["ask-0a0a0a0a0a0a0a", "ask-1234567890abcd"];

  /** Hold Yes in the chat under `first`, draw `second` over the same screen, let go. The asks the phone answered. */
  async function heldAcross(first: HoldNote, second: HoldNote): Promise<string[]> {
    const answered: string[] = [];
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId: PANE_ID, text: PERM, truncated: false, revision: 1 })),
      http.post(/\/api\/ask\/[^/]+$/, ({ request }) => {
        const id = new URL(request.url).pathname.split("/").at(-1)!;
        answered.push(id);
        return HttpResponse.json({ receipt: { askId: id, outcome: "sent", keys: [], channel: "hook" } });
      }),
    );
    const poll = { to: (_: HoldNote): void => undefined };
    function Chat() {
      const [hold, setHold] = useState(first);
      poll.to = setHold;
      const agent: AgentView = { ...fixtureAgents[0]!, agent: "claude", sendProtocol: true, hold, surface: { revision: 1, turn: "idle", modal: { ask: holdAskOfNote(hold) }, composer: "unknown" } };
      return <AgentChat paneId={PANE_ID} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={PERM} revision={1} onBack={vi.fn()} onSelect={vi.fn()} />;
    }
    render(<RouterProvider router={createMemoryRouter([{ path: "/", element: withHeaderHost(<Chat />) }])} />);
    const yes = async () => (await screen.findAllByRole("button", { name: /^(1\s*)?Yes$/ })).at(-1)!;
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseLeft>]", target: await yes() });
    act(() => poll.to(second));
    await user.pointer({ keys: "[/MouseLeft]", target: await yes() });
    await new Promise((settle) => setTimeout(settle, 50));
    return answered;
  }

  it("held on request A, let go on request B with the same words: B is not answered", async () => {
    expect(await heldAcross(note(REQUEST_A), note(REQUEST_B))).toEqual([]);
  });

  it("control: the same request drawn again, and the hook taking the dialog on screen as its own, keep the tap", async () => {
    expect(await heldAcross(note(REQUEST_A), note(REQUEST_A, { since: 2 }))).toEqual([REQUEST_A]);
    cleanup();
    expect(await heldAcross(note(REQUEST_A, { adopted: false }), note(REQUEST_A))).toEqual([REQUEST_A]);
  });
});

describe("an unread dialog is its rows, for a key that answers it (F17)", () => {
  const rows = (name: string, above = "Working on it"): StyledLine[] => splitLines(parseAnsi(["\u273b Churning for 4s", above, `Remove the ${name} environment?`, "  Keep it", "  Remove it", "esc dismiss"].join("\n")));
  const card = (lines: StyledLine[], over: Partial<Parameters<typeof UnreadDialogBlock>[0]> = {}) => <UnreadDialogBlock cancel={{ key: "Escape", agent: "opencode", signature: "x" }} lines={lines} onAction={vi.fn()} paneId="w1:p1" {...over} />;
  const escape = (): HTMLElement => button(/Tap again|^Esc$/);

  it("armed on A, the second press held on A and let go on B: nothing goes out", async () => {
    const onAction = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(card(rows("staging"), { onAction }));
    await user.click(escape());
    await user.pointer({ keys: "[MouseLeft>]", target: escape() });
    act(() => rerender(card(rows("production"), { onAction })));
    await user.pointer({ keys: "[/MouseLeft]", target: escape() });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("Send anyway counts for the screen the person saw", async () => {
    const onTypeAnyway = vi.fn();
    await pressAcross(card(rows("staging"), { onTypeAnyway }), card(rows("production"), { onTypeAnyway }), () => button("Send anyway"));
    expect(onTypeAnyway).not.toHaveBeenCalled();
  });

  it("control: a spinner ticking over the same dialog keeps the tap; the report and the cross never wait for the rows", async () => {
    const onAction = vi.fn();
    const ticking = splitLines(parseAnsi(["\u2736 Churning for 9s", "Working on it", "Remove the staging environment?", "  Keep it", "  Remove it", "esc dismiss"].join("\n")));
    const user = userEvent.setup();
    const { rerender } = render(card(rows("staging"), { onAction }));
    await user.click(escape());
    await user.pointer({ keys: "[MouseLeft>]", target: escape() });
    act(() => rerender(card(ticking, { onAction })));
    await user.pointer({ keys: "[/MouseLeft]", target: escape() });
    expect(onAction).toHaveBeenCalledTimes(1);
    cleanup();
    const [onReport, onClose] = [vi.fn(), vi.fn()];
    await pressAcross(card(rows("staging"), { onReport }), card(rows("staging", "Still on it"), { onReport }), () => button(/Report/));
    expect(onReport).toHaveBeenCalledTimes(1);
    cleanup();
    await pressAcross(card(rows("staging"), { onClose }), card(rows("staging", "Still on it"), { onClose }), () => button(/^Close/));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

const lifted = cardOf(styled("claude--v2-1-353-ask-several-live-q3-many-ticked--w120"), "multi-select").multi;
if (lifted.phase !== "checkbox" || lifted.field === undefined) throw new Error("the fixture is no pick-many question with a field");
type Checkbox = Extract<MultiSelectModel, { phase: "checkbox" }>;
const many: Checkbox = lifted;
const manyField = lifted.field;
const withField = (over: Partial<typeof manyField>): Checkbox => ({ ...many, field: { ...manyField, ...over } });
const ticked = (at: number, checked: boolean): Checkbox => ({ ...many, field: { ...manyField, focused: false, pointer: "above" }, options: many.options.map((o, i) => (i === at ? { ...o, checked } : o)) });
const box = (at: number): HTMLElement => screen.getAllByRole("checkbox")[at]!;
const advance = (): HTMLElement => button(many.advanceLabel);

describe("the rows of a pick-many question the held control acts on (F18, F19)", () => {
  const across = async (a: Checkbox, b: Checkbox, target: () => HTMLElement) => {
    const onAction = vi.fn();
    await pressAcross(<MultiSelectBlock multi={a} onAction={onAction} />, <MultiSelectBlock multi={b} onAction={onAction} />, target);
    cleanup();
    return onAction.mock.calls.length;
  };

  it("F18: Next does not send a ticked answer that someone changed at the desk", async () => {
    const typing = { focused: true, pointer: "on", checked: true } as const;
    const left = { focused: false, pointer: "above", checked: true } as const;
    expect.soft(await across(withField({ ...typing, text: "2" }), withField({ ...left, text: "kiwi" }), advance)).toBe(0);
    expect.soft(await across(withField({ ...typing, text: "2" }), withField({ ...typing, text: "kiwi" }), advance)).toBe(0);
    expect.soft(await across(withField({ ...left, text: "kiwi", checked: false }), withField({ ...left, text: "kiwi" }), advance)).toBe(0);
  });

  it("control: the pointer leaving the field, an unticked draft growing and another row's tick keep Next", async () => {
    expect.soft(await across(withField({ focused: true, pointer: "on", checked: true, text: "kiwi" }), withField({ focused: false, pointer: "above", checked: true, text: "kiwi" }), advance)).toBe(1);
    expect.soft(await across(withField({ focused: true, pointer: "on", checked: false, text: "ki" }), withField({ focused: true, pointer: "on", checked: false, text: "kiw" }), advance)).toBe(1);
    expect.soft(await across(ticked(1, false), ticked(1, true), advance)).toBe(1);
  });

  it("F19: a held row whose own tick changed under the finger is not toggled back", async () => {
    expect.soft(await across(ticked(0, true), ticked(0, false), () => box(0))).toBe(0);
    const typed = (checked: boolean) => withField({ focused: false, pointer: "above", text: "kiwi", checked });
    expect.soft(await across(typed(true), typed(false), () => box(many.options.length))).toBe(0);
  });

  it("control: another row's tick, or the typed row's, keeps the held row's tap", async () => {
    expect.soft(await across(ticked(1, true), ticked(1, false), () => box(0))).toBe(1);
    const typed = (checked: boolean) => withField({ focused: false, pointer: "above", text: "kiwi", checked });
    expect.soft(await across(typed(true), typed(false), () => box(0))).toBe(1);
  });
});

describe("a menu: what the highlight means to each control (F20, F21)", () => {
  const MODEL = pane("claude--menu-model-picker");
  const [first, moved, other] = [MODEL, pane("claude--menu-model-picker-moved"), swap(MODEL, "5. Haiku", "5. Other")].map((text) => cardOf(text, "menu"));
  const menu = (card: Card<"menu">, onAction = vi.fn()) => <MenuBlock menu={card.menu} lines={card.lines} onAction={onAction} />;
  const across = async (b: Card<"menu">, target: () => HTMLElement) => {
    const onAction = vi.fn();
    await pressAcross(menu(first!, onAction), menu(b, onAction), target);
    cleanup();
    return onAction.mock.calls.length;
  };
  const cancel = (): HTMLElement => button("Cancel");

  it("F20: a moved highlight keeps Cancel and Put away; the commit key still counts the row it takes", async () => {
    expect.soft(await across(moved!, cancel)).toBe(1);
    await pressAcross(menu(first!), menu(moved!), () => document.querySelector<HTMLElement>('[data-slot="card-view-toggle"]')!);
    expect.soft(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    cleanup();
    expect.soft(await across(moved!, () => button("Set as default"))).toBe(0);
  });

  it("F21: a replaced list stops the arrows, Cancel and Put away", async () => {
    expect.soft(await across(other!, () => button("Move down"))).toBe(0);
    expect.soft(await across(other!, cancel)).toBe(0);
    await pressAcross(menu(first!), menu(other!), () => document.querySelector<HTMLElement>('[data-slot="card-view-toggle"]')!);
    expect.soft(screen.queryByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("control: a list that scrolled under the highlight, or an effort level that changed, keeps the arrows", async () => {
    // Five rows of a longer list: one Down past the last one shows rows 2 to 6.
    const scrolled = swap(swap(swap(moved!.menu.signature, /^ *1\. .*\n/m, ""), /^( *)\u276f 3\./m, "$1  3."), /^( *)( {2})5\. (.*)$/m, "$1  5. $3\n$1\u276f 6. Sonnet (1M context)    Sonnet 5 with 1M context");
    expect.soft(await across({ ...first!, menu: { ...first!.menu, signature: scrolled } }, () => button("Move down"))).toBe(1);
    const louder = cardOf(swap(MODEL, "Medium effort", "High effort"), "menu");
    expect.soft(await across(louder, () => button("Move down"))).toBe(1);
    expect.soft(await across(louder, cancel)).toBe(1);
  });

  it("F12 on a menu card: its commit key held on request A does not answer request B", async () => {
    const onAction = vi.fn();
    const held = (askId: string) => <MenuBlock menu={first!.menu} lines={first!.lines} onAction={onAction} askId={askId} />;
    await pressAcross(held("ask-a"), held("ask-b"), () => button("Set as default"));
    expect(onAction).not.toHaveBeenCalled();
    cleanup();
    await pressAcross(held("ask-a"), held("ask-a"), () => button("Set as default"));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("control: an arrow is not posted to the ask, so the new id its last move gave the menu keeps the next one", async () => {
    const onAction = vi.fn();
    const at = (card: Card<"menu">, askId: string) => <MenuBlock menu={card.menu} lines={card.lines} onAction={onAction} askId={askId} />;
    await pressAcross(at(first!, "ask-a"), at(moved!, "ask-b"), () => button("Move down"));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("Put away on a menu with no numbered rows still counts what it is about", async () => {
    const alert = stripSgr(readFileSync(join(import.meta.dirname, "..", "lib", "harness", "agy", "fixtures", "agy--v1526-subagent-approval--w120.txt"), "utf8"));
    const [tmp, opt] = [cardOf(alert, "menu", "agy"), cardOf(swap(alert, "Bash(ls /tmp)", "Bash(ls /opt)"), "menu", "agy")];
    const view = () => document.querySelector<HTMLElement>('[data-slot="card-view-toggle"]')!;
    await pressAcross(menu(tmp), menu(opt), view);
    expect(screen.getByRole("button", { name: /Approve/ })).toBeInTheDocument();
  });
});

/** Hold the button named `name` on the prompt lifted from `a`, let go on the one from `b`: how often it was answered. */
async function promptAcross(a: string, b: string, name: RegExp, harness = "claude"): Promise<number> {
  const onAction = vi.fn(() => true);
  const [one, two] = [cardOf(a, "prompt-select", harness).prompt, cardOf(b, "prompt-select", harness).prompt];
  const at = one.options.findIndex((o) => name.test(o.label));
  if (at < 0) throw new Error(`no option reads ${String(name)}`);
  const rowAt = (): HTMLElement => screen.getAllByRole("button")[at]!;
  await pressAcross(<PromptSelectBlock prompt={one} onAction={onAction} />, <PromptSelectBlock prompt={two} onAction={onAction} />, rowAt);
  cleanup();
  return onAction.mock.calls.length;
}

describe("a prompt redrawn by itself keeps the tap (F22, F23, F24)", () => {
  const RESUME = pane("claude--menu-resume-picker--w120-first");
  const age = RESUME.match(/\d+ \w+ ago/)![0];
  const resumed = (words: string): string => swap(RESUME, age, words);
  const anySession = /./;

  it("F22: a session's age ticks from now to a second ago", async () => {
    expect.soft(await promptAcross(resumed("now"), resumed("1 second ago"), anySession)).toBe(1);
    expect.soft(await promptAcross(resumed("59 seconds ago"), resumed("1 minute ago"), anySession)).toBe(1);
  });

  it("control: a session's branch or size that says something else is another session, and `now` in a name stays", async () => {
    const meta = RESUME.split("\n").find((row) => row.includes(age))!;
    const branch = meta.split(" \u00b7 ")[1]!;
    expect.soft(await promptAcross(RESUME, RESUME.replace(meta, meta.replace(branch, `${branch}2`)), anySession)).toBe(0);
    expect.soft(await promptAcross(RESUME, RESUME.replace(meta, meta.replace(branch, "now")), anySession)).toBe(0);
  });

  it("F23: the effort note fades from the dialog's top edge", async () => {
    const note = pane("claude--v2289-switch-model-yes--w50");
    const plain = swap(note, /^\u2594+ \u25cf high \u00b7 \/effort \u2594$/m, "\u2594".repeat(50));
    expect.soft(await promptAcross(note, plain, /^Yes/)).toBe(1);
    expect.soft(await promptAcross(plain, note, /^Yes/)).toBe(1);
    const usage = swap(note, "\u25cf high \u00b7 /effort", "89% of your weekly limit");
    expect.soft(await promptAcross(usage, plain, /^Yes/)).toBe(1);
  });

  it("control: a word in the dialog under that edge counts", async () => {
    const note = pane("claude--v2289-switch-model-yes--w50");
    expect(await promptAcross(note, swap(note, "history gets re-read", "history gets deleted"), /^Yes/)).toBe(0);
  });

  it("F24: Grok's radio mark moves to another row", async () => {
    expect(await promptAcross(pane("grok--permission-rm"), pane("grok--permission-rm-moved"), /^Yes, proceed/, "grok")).toBe(1);
  });

  it("control: Grok's command, and a radio mark inside a row's own words, count", async () => {
    const rm = pane("grok--permission-rm");
    expect.soft(await promptAcross(rm, swap(rm, "rm hello.txt", "rm world.txt"), /^Yes, proceed/, "grok")).toBe(0);
    expect.soft(await promptAcross(swap(rm, "for anything (", "for (\u25cf) anything ("), swap(rm, "for anything (", "for (\u25cb) anything ("), /^Yes, proceed/, "grok")).toBe(0);
  });
});

describe("the count under the Codex header (F25)", () => {
  const HOOKS = swap(pane("codex--v0167-hooks-review--w80"), "  Hooks need review", "Hooks need review");

  it("one hook became two: Trust all is not answered", async () => {
    expect(await promptAcross(HOOKS, swap(HOOKS, "1 hook is new or changed.", "2 hooks are new or changed."), /^Trust all/, "codex")).toBe(0);
  });

  it("control: the same count with the pointer moved answers", async () => {
    expect(await promptAcross(HOOKS, swap(swap(HOOKS, "\u203a 1. ", "  1. "), "  2. ", "\u203a 2. "), /^Trust all/, "codex")).toBe(1);
  });
});

describe("Not now on a trick's card (the last plain button)", () => {
  const trick = (id: string) => ({ ...collieCard("proposal", id, { summary: `proposes ${id}`, options: [{ intent: "yes", label: "Switch it on" }, { intent: "later", label: "Not now" }] }), id });
  const later = (): HTMLElement => button(/Not now/);

  it("held on one trick, let go on the next one's card: that one stays; its own redraw closes it", () => {
    const [legs, arms] = [trick("legs"), trick("arms")];
    const card = (decision: typeof legs, onLater: () => void) => <ChatApprovalCard decision={decision} answer={HILL_IDLE} onSend={vi.fn()} onLater={onLater} />;
    for (const [next, times] of [[arms, 0], [{ ...legs }, 1]] as const) {
      const onLater = vi.fn();
      const { rerender } = render(card(legs, onLater));
      const touch = { pointerId: 4, pointerType: "touch", isPrimary: true };
      fireEvent.pointerDown(later(), touch);
      act(() => rerender(card(next, onLater)));
      // A tap's click lands on what is under the finger when it lifts.
      fireEvent.pointerUp(later(), touch);
      fireEvent.click(later(), { detail: 1 });
      expect.soft(onLater).toHaveBeenCalledTimes(times);
      cleanup();
    }
  });
});

describe("the self-answer countdown of an unattended permission (F28)", () => {
  /** A background agent's permission with the countdown where Claude Code draws it, the last thing above the question. */
  const waiting = (clock: string): string => {
    const rows = pane("claude--v2303-permission-bash-bg-agent-rm--w160").split("\n");
    const at = rows.findIndex((r) => r.includes("Dangerous rm operation"));
    if (at < 0) throw new Error("the fixture lost its warning row");
    return rows.toSpliced(at + 1, 0, ` \u2502 \u26a0 Claude Code will automatically block this request in ${clock}, to avoid holding up an unattended session`).join("\n");
  };

  it("1:20 to 1:19 keeps the tap", async () => {
    expect(await promptAcross(waiting("1:20"), waiting("1:19"), /^Yes/)).toBe(1);
  });

  it("control: a changed command under the same tick is another request", async () => {
    expect(await promptAcross(waiting("1:20"), swap(waiting("1:19"), "level.py", "other.py"), /^Yes/)).toBe(0);
  });
});
