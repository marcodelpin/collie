import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { CommandPalette } from "./command-palette";
import { commandsFor, firstScreen, MOST_USED_LIMIT } from "@/lib/agent-commands";
import { fetchClaudeCommands, type ClaudeCommand } from "@/lib/api";
import { server } from "@/test/setup";

// The first screen of the command list: the person's most used commands above the shipped ones.

function found(command: string, usedRank?: number): ClaudeCommand {
  const row: ClaudeCommand = { command, description: `About ${command}`, argHint: "" };
  if (usedRank !== undefined) row.usedRank = usedRank;
  return row;
}

/** Opens the sheet on a pane whose machine answers `rows`, and waits until they are in. */
async function open(rows: readonly ClaudeCommand[], agent = "claude") {
  server.use(http.get("/api/pane/w1%3Ap1/claude-commands", () => HttpResponse.json({ commands: rows })));
  const props = { onClose: vi.fn(), onInsert: vi.fn(), onSubmit: vi.fn() };
  render(<CommandPalette open agent={agent} paneId="w1:p1" {...props} />);
  await screen.findByPlaceholderText(`Search ${String(commandsFor(agent, [], rows).length)} commands\u2026`);
  await waitFor(() => expect(document.querySelector("[aria-busy=true]")).toBeNull());
  return props;
}

/** The commands on screen, top to bottom. */
function shown(): string[] {
  return within(screen.getByRole("dialog"))
    .getAllByRole("button")
    .flatMap((button) => /^[/$][\w:-]+/.exec(button.querySelector(".font-mono")?.textContent ?? "")?.[0] ?? []);
}

const shippedCommon = commandsFor("claude").filter((c) => c.common).map((c) => c.command);
/** Every other command, in order of name, with these found ones among them. */
const others = (...unused: string[]) =>
  [...commandsFor("claude").filter((c) => !c.common).map((c) => c.command), ...unused].toSorted((a, b) => a.localeCompare(b));

describe("CommandPalette, the most used commands", () => {
  it("shows them above the shipped ones, most used first, and the unused found ones among the others", async () => {
    await open([found("/aaa"), found("/wrap-up", 2), found("/try-again", 1)]);
    expect(screen.getByText("Most used")).toBeInTheDocument();
    expect(shown()).toEqual(["/try-again", "/wrap-up", ...shippedCommon, ...others("/aaa")]);
  });

  it("puts a most used command into the box and never submits it", async () => {
    const props = await open([found("/try-again", 1)]);
    await userEvent.click(screen.getByText("/try-again"));
    expect(props.onInsert).toHaveBeenCalledExactlyOnceWith("/try-again ");
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("without a rank, as from an older bridge, shows no used section", async () => {
    await open([found("/wrap-up"), found("/try-again")]);
    expect(screen.queryByText("Most used")).toBeNull();
    expect(shown()).toEqual([...shippedCommon, ...others("/wrap-up", "/try-again")]);
  });

  it("shows a shipped command that is also used once, with its two taps", async () => {
    const props = await open([found("/clear", 1), found("/wrap-up", 2)]);
    expect(shown()).toEqual(["/clear", "/wrap-up", ...shippedCommon.filter((c) => c !== "/clear"), ...others()]);
    await userEvent.click(screen.getByText("/clear"));
    expect(props.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Confirm?")).toBeInTheDocument();
  });

  it("takes the section away while a search runs, and the search finds everything", async () => {
    await open([found("/aaa"), found("/try-again", 1)]);
    await userEvent.type(screen.getByPlaceholderText(/Search \d+ commands/), "/aa");
    expect(screen.queryByText("Most used")).toBeNull();
    expect(shown()).toEqual(["/aaa"]);
  });

  it("shows no empty note when an agent ships nothing but the person has used commands", async () => {
    await open([found("/mine", 1)], "hermes");
    expect(shown()).toEqual(["/mine"]);
    expect(screen.queryByText(/No commands match/)).toBeNull();
  });
});

describe("firstScreen", () => {
  it("stops at the limit; what is past it stays in the search", () => {
    const rows = Array.from({ length: MOST_USED_LIMIT + 5 }, (_, i) => found(`/x${String(i)}`, i + 1));
    const all = commandsFor("claude", [], rows);
    expect(firstScreen(all).used.map((c) => c.command)).toEqual(rows.slice(0, MOST_USED_LIMIT).map((r) => r.command));
    expect(all.some((c) => c.command === `/x${String(MOST_USED_LIMIT + 4)}`)).toBe(true);
  });

  it("is untouched by ranks when the operator's own rows replace the list", () => {
    const mine = { command: "/deploy", description: "Mine", takesArg: false, argHint: "" };
    const { used, common } = firstScreen(commandsFor("claude", [mine], [found("/deploy", 1), found("/wrap-up", 2)]));
    expect(used).toEqual([]);
    expect(common.map((c) => c.command)).toEqual(["/deploy"]);
  });
});

describe("fetchClaudeCommands", () => {
  it("keeps a whole positive rank and drops any other value", async () => {
    const answer = [1, 0, -2, 1.5, "3", null].map((usedRank, i) => ({ command: `/r${String(i)}`, description: "", argHint: "", usedRank }));
    server.use(http.get("/api/pane/w1%3Ap1/claude-commands", () => HttpResponse.json({ commands: answer })));
    const rows = await fetchClaudeCommands("w1:p1");
    expect(rows).toHaveLength(6);
    expect(rows.filter((row) => "usedRank" in row)).toEqual([{ command: "/r0", description: "", argHint: "", usedRank: 1 }]);
  });

  it("cuts a list or a text past what a bridge sends", async () => {
    const answer = Array.from({ length: 1005 }, (_, i) => ({ command: `/r${String(i)}`, description: "d".repeat(500), argHint: "h".repeat(500) }));
    server.use(http.get("/api/pane/w1%3Ap1/claude-commands", () => HttpResponse.json({ commands: answer })));
    const rows = await fetchClaudeCommands("w1:p1");
    expect(rows).toHaveLength(1000);
    expect([rows[0]?.description.length, rows[0]?.argHint.length]).toEqual([200, 200]);
  });
});
