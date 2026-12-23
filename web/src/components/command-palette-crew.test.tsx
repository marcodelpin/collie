import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { CommandPalette } from "./command-palette";
import { server } from "@/test/setup";

// The command panel over panes of several machines. Two machines can use the same pane id, so every case here
// keeps the id and changes only the machine: what one machine answered must never show on the other's pane.

const URL_OF_LIST = "/api/pane/w1%3Ap1/claude-commands";
const props = { open: true, onClose: vi.fn(), agent: "claude", paneId: "w1:p1", onInsert: vi.fn(), onSubmit: vi.fn() };
const search = () => screen.getByPlaceholderText(/Search \d+ commands/);
const row = (command: string, usedRank: number) => ({ command, description: "An example", argHint: "", usedRank });

describe("CommandPalette on a crew", () => {
  it("shows each machine's own rows, one machine after the other, and nothing of the first while the second is asked", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const asked: (string | null)[] = [];
    server.use(
      http.get(URL_OF_LIST, async ({ request }) => {
        const host = new URL(request.url).searchParams.get("host");
        asked.push(host);
        if (host === "desk") return HttpResponse.json({ commands: [row("/alpha", 1)] });
        await held;
        return HttpResponse.json({ commands: [row("/beta", 1)] });
      }),
    );
    const { rerender } = render(<CommandPalette {...props} scope={{ host: "desk" }} />);
    expect(await screen.findByText("/alpha")).toBeInTheDocument();

    rerender(<CommandPalette {...props} scope={{ host: "laptop" }} />);
    expect(screen.queryByText("/alpha")).toBeNull();
    await waitFor(() => expect(asked).toEqual(["desk", "laptop"]));
    expect(screen.queryByText("/alpha")).toBeNull();
    release();
    expect(await screen.findByText("/beta")).toBeInTheDocument();
    expect(screen.queryByText("/alpha")).toBeNull();
  });

  it("drops a late answer of the machine the person left", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(URL_OF_LIST, async ({ request }) => {
        if (new URL(request.url).searchParams.get("host") === "laptop") return HttpResponse.json({ commands: [row("/beta", 1)] });
        await held;
        return HttpResponse.json({ commands: [row("/alpha", 1)] });
      }),
    );
    const { rerender } = render(<CommandPalette {...props} scope={{ host: "desk" }} />);
    rerender(<CommandPalette {...props} scope={{ host: "laptop" }} />);
    expect(await screen.findByText("/beta")).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("/alpha")).toBeNull();
    expect(screen.getByText("/beta")).toBeInTheDocument();
  });

  it.each([404, 501, 503])("keeps the shipped commands and shows no error when the machine answers %i", async (status) => {
    let calls = 0;
    server.use(
      http.get(URL_OF_LIST, () => {
        calls += 1;
        return HttpResponse.json({ error: "no" }, { status });
      }),
    );
    render(<CommandPalette {...props} scope={{ host: "laptop" }} />);
    await waitFor(() => expect(calls).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("/clear")).toBeInTheDocument();
    expect(screen.queryByText("Most used")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not carry an armed confirm or a search over to another machine", async () => {
    server.use(http.get(URL_OF_LIST, () => HttpResponse.json({ commands: [] })));
    const user = userEvent.setup();
    const { rerender } = render(<CommandPalette {...props} scope={{ host: "desk" }} />);
    await user.type(search(), "clear");
    await user.click(screen.getByText("/clear"));
    expect(screen.getByText("Confirm?")).toBeInTheDocument();
    rerender(<CommandPalette {...props} scope={{ host: "laptop" }} />);
    await waitFor(() => expect(screen.queryByText("Confirm?")).toBeNull());
    expect(search()).toHaveValue("");
    expect(props.onSubmit).not.toHaveBeenCalled();
  });
});
