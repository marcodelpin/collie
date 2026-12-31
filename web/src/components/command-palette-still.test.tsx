import { act, fireEvent, render, screen, within } from "@testing-library/react";

import { CommandPalette } from "./command-palette";
import { commandsFor } from "@/lib/agent-commands";
import { fetchClaudeCommands, type ClaudeCommand } from "@/lib/api";

// No row on screen moves under the finger, whenever the pane's list arrives (DESIGN.md, section 2: "Every
// layout shift is a defect"). The answer is held back on a fake clock; positions are the order of the rows.

vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), fetchClaudeCommands: vi.fn() }));

const FAULT = "fault";
type Answer = readonly ClaudeCommand[] | typeof FAULT;

/** The pane's machine answers `answer` after `ms`; `Infinity` is a machine that never does. */
function answerAfter(ms: number, answer: Answer) {
  vi.mocked(fetchClaudeCommands).mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        if (ms === Infinity) return;
        setTimeout(() => (answer === FAULT ? reject(new Error("503")) : resolve([...answer])), ms);
      }),
  );
}

const mine = (i: number, usedRank: number): ClaudeCommand => ({ command: `/mine-${String(i)}`, description: "An example", argHint: "", usedRank });
const used = (n: number): ClaudeCommand[] => Array.from({ length: n }, (_, i) => mine(i + 1, i + 1));

const calls: string[] = [];
const props = {
  onClose: vi.fn(),
  agent: "claude",
  paneId: "w1:p1",
  onInsert: (text: string) => void calls.push(`box ${text.trim()}`),
  onSubmit: (text: string) => void calls.push(`send ${text}`),
};

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function buttons(): HTMLElement[] {
  return within(screen.getByRole("dialog"))
    .getAllByRole("button")
    .filter((button) => button.querySelector(".font-mono") !== null);
}
const nameOf = (button: HTMLElement) => button.querySelector(".font-mono")?.textContent ?? "";
const shown = () => buttons().map(nameOf);

function tap(el: Element) {
  fireEvent.pointerDown(el);
  fireEvent.click(el, { detail: 1 });
}

const shipped = commandsFor("claude");
/** A first screen with no used command: the common rows, then the others in order of name. */
function screenOf(rows: readonly { command: string; common: boolean }[]): string[] {
  const first = rows.filter((c) => c.common).map((c) => c.command);
  const others = rows.filter((c) => !c.common).map((c) => c.command);
  return [...first, ...others.toSorted((a, b) => a.localeCompare(b))];
}
const drawn = screenOf(shipped);
const names = (rows: readonly ClaudeCommand[]) => rows.map((r) => r.command);
/** What one tap on the row does; a dangerous one only arms. */
function effectOf(command: string): string[] {
  const c = shipped.find((row) => row.command === command);
  if (c === undefined || c.takesArg) return [`box ${command}`];
  return c.dangerous ? [] : [`send ${command}`];
}

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
});
afterEach(() => vi.useRealTimers());

const TIMES: readonly [string, number, Answer | undefined][] = [
  ["after 100 ms", 100, undefined],
  ["after 300 ms", 300, undefined],
  ["after 2 s", 2000, undefined],
  ["never", Infinity, undefined],
  ["with an error after 300 ms", 300, FAULT],
  ["with an error after 2 s", 2000, FAULT],
];

// A loaded host needs longer than the default; the clock in the test is fake.
describe.each([1, 2, 3, 5, 10])("CommandPalette with %i used commands", { timeout: 30_000 }, (n) => {
  it.each(TIMES)("an answer that comes %s: a tap runs the row the person aimed at", async (_name, ms, fault) => {
    const rows = used(n);
    answerAfter(ms, fault ?? rows);
    render(<CommandPalette open {...props} />);

    // Walk past every moment something can change; a row drawn at a place is still there at every later step.
    let before = shown();
    for (const step of [50, 100, 100, 100, 240, 20, 1380, 20, 1000]) {
      await wait(step);
      const now = shown();
      expect(now.slice(0, before.length)).toEqual(before);
      // The person aims at what was on screen before this step, and the tap lands after it.
      if (now.length !== before.length) {
        for (const [place, aimed] of before.entries()) {
          calls.length = 0;
          tap(buttons()[place]!);
          expect({ aimed, calls: [...calls] }).toEqual({ aimed, calls: effectOf(aimed) });
        }
      }
      before = now;
    }

    if (fault === FAULT || ms === Infinity) expect(shown()).toEqual(drawn);
    else if (ms > 600) expect(shown()).toEqual([...drawn, ...names(rows)]);
    else expect(shown()).toEqual([...names(rows), ...drawn]);
  });
});

describe("CommandPalette, the wait for the pane's list", () => {
  it("draws no row until the answer, at most 600 ms, and a tap meanwhile does nothing", async () => {
    answerAfter(Infinity, []);
    render(<CommandPalette open {...props} />);
    await wait(590);
    const skeleton = document.querySelector("[data-slot=commands-skeleton]")!;
    expect(shown()).toEqual([]);
    tap(skeleton);
    expect(calls).toEqual([]);
    await wait(20);
    expect(shown()).toEqual(drawn);
  });

  it("drops a tap that began before the rows were there and ends on one", async () => {
    answerAfter(100, used(3));
    render(<CommandPalette open {...props} />);
    fireEvent.pointerDown(document.querySelector("[data-slot=commands-skeleton]")!);
    await wait(100);
    const first = buttons()[0]!;
    fireEvent.click(first, { detail: 1 });
    expect(calls).toEqual([]);
    tap(first);
    expect(calls).toEqual(["box /mine-1"]);
  });

  it("does not repeat below a used command that is already on screen", async () => {
    answerAfter(1000, [{ command: "/compact", description: "", argHint: "", usedRank: 1 }, mine(1, 2)]);
    render(<CommandPalette open {...props} />);
    await wait(1100);
    expect(shown()).toEqual([...drawn, "/mine-1"]);
  });

  it.each([
    ["an agent with no loader", { agent: "hermes" }, []],
    ["the operator's own rows", { mine: [{ command: "/deploy", description: "Mine", takesArg: false, argHint: "" }] }, ["/deploy"]],
    ["an agent whose use nobody counts", { agent: "codex" }, screenOf(commandsFor("codex"))],
  ])("does not wait at all with %s", (_name, over, expected) => {
    answerAfter(Infinity, []);
    render(<CommandPalette open {...props} {...over} />);
    expect(document.querySelector("[data-slot=commands-skeleton]")).toBeNull();
    expect(shown()).toEqual(expected);
  });

  it.each([
    ["during the wait are drawn at once", 100, ["/deploy"]],
    ["after the drawing leave the rows on screen where they are", 700, drawn],
  ])("the operator's own rows that land %s", async (_name, ms, expected) => {
    answerAfter(Infinity, []);
    const { rerender } = render(<CommandPalette open {...props} />);
    await wait(ms);
    rerender(<CommandPalette open {...props} mine={[{ command: "/deploy", description: "Mine", takesArg: false, argHint: "" }]} />);
    expect(shown()).toEqual(expected);
  });

  it("keeps the sheet at one height while rows may still come, also when the operator's own rows land meanwhile", () => {
    answerAfter(Infinity, []);
    const own = [{ command: "/deploy", description: "Mine", takesArg: false, argHint: "" }];
    const { rerender } = render(<CommandPalette open {...props} />);
    const panel = () => document.querySelector("[data-presentation]")!;
    expect(panel()).toHaveClass("h-[85dvh]");
    rerender(<CommandPalette open {...props} mine={own} />);
    expect(panel()).toHaveClass("h-[85dvh]");
    rerender(<CommandPalette open={false} {...props} mine={own} />);
    rerender(<CommandPalette open {...props} mine={own} />);
    expect(panel()).not.toHaveClass("h-[85dvh]");
    expect(shown()).toEqual(["/deploy"]);
  });
});

describe("CommandPalette, the next opening of the same pane", () => {
  it("draws the last answer at once and keeps its order when a new one arrives; that one serves the opening after", async () => {
    const [a, b] = [used(2), [mine(2, 1), mine(1, 2)]];
    answerAfter(100, a);
    const { rerender } = render(<CommandPalette open {...props} />);
    await wait(100);
    rerender(<CommandPalette open={false} {...props} />);

    answerAfter(300, b);
    rerender(<CommandPalette open {...props} />);
    expect(shown()).toEqual([...names(a), ...drawn]);
    await wait(400);
    expect(shown()).toEqual([...names(a), ...drawn]);
    rerender(<CommandPalette open={false} {...props} />);

    rerender(<CommandPalette open {...props} />);
    expect(shown()).toEqual([...names(b), ...drawn]);
  });

  it("starts from an answer that came after the sheet was closed, and asks once for two openings in a row", async () => {
    vi.mocked(fetchClaudeCommands).mockClear();
    answerAfter(2000, used(1));
    const { rerender } = render(<CommandPalette open {...props} />);
    await wait(700);
    rerender(<CommandPalette open={false} {...props} />);
    rerender(<CommandPalette open {...props} />);
    expect(fetchClaudeCommands).toHaveBeenCalledTimes(1);
    rerender(<CommandPalette open={false} {...props} />);
    await wait(1400);
    rerender(<CommandPalette open {...props} />);
    expect(shown()).toEqual(["/mine-1", ...drawn]);
  });
});

describe("CommandPalette, a search while the list is on its way", () => {
  const type = (value: string) => fireEvent.change(screen.getByPlaceholderText(/Search \d+ commands/), { target: { value } });

  it("adds new hits below the ones on screen, and the next letter searches the newest rows in their order", async () => {
    answerAfter(1000, [{ command: "/mine-1", description: "Like compact", argHint: "" }]);
    render(<CommandPalette open {...props} />);
    await wait(700);
    type("comp");
    const before = shown();
    expect(before).toContain("/compact");
    await wait(400);
    expect(shown()).toEqual([...before, "/mine-1"]);
    type("compact");
    expect(shown()).toContain("/mine-1");
  });

  it("ranks the first results on the list that came while nothing was drawn yet", async () => {
    answerAfter(200, [{ command: "/directory-tools", description: "Mine", argHint: "" }]);
    render(<CommandPalette open {...props} />);
    type("directory");
    await wait(300);
    expect(shown()[0]).toBe("/directory-tools");
  });

  it("keeps a hit that the new answer no longer has until the query changes", async () => {
    answerAfter(100, used(2));
    const { rerender } = render(<CommandPalette open {...props} />);
    await wait(100);
    rerender(<CommandPalette open={false} {...props} />);
    answerAfter(300, used(2).slice(1));
    rerender(<CommandPalette open {...props} />);
    type("/mine");
    await wait(400);
    expect(shown()).toEqual(["/mine-1", "/mine-2"]);
    type("/mine-");
    expect(shown()).toEqual(["/mine-2"]);
  });
});
