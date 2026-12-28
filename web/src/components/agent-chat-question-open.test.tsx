import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryRouter, RouterProvider } from "react-router";

import { t } from "@/lib/i18n";
import type { JsonValue } from "@/lib/json";
import { useStatus } from "@/lib/status";
import type { AgentView } from "@/lib/types";
import { server } from "@/test/setup";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

// The digit of a choice answers a question of Claude's newer form at once. If a version only moves its pointer,
// the question is still on the screen after the key, and the phone must not say Sent (collie-9r3 F7).

vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const OPEN = readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", "claude--v2-1-339-select-one--w120.txt"), "utf8");
const POINTED = OPEN.replace("\u276f", " ").replace(/ (\S*)2\. /, "\u276f$12. ");
const DONE = "\u25cf Banana it is.\n";

function StatusLine() {
  const status = useStatus();
  return <div data-testid="status">{status?.text ?? ""}</div>;
}

/** Mount Chat on the question; a read after the key answers `after`. */
function mount(after: string) {
  const posted: JsonValue[] = [];
  const agent: AgentView = { ...fixtureAgents[0]!, sendProtocol: true };
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () =>
      HttpResponse.json({ paneId: agent.paneId, text: posted.length > 0 ? after : OPEN, truncated: false, revision: 7 + posted.length })),
    http.post(/\/api\/pane\/[^/]+\/keys$/, async ({ request }) => {
      // SAFETY: the phone's own JSON.stringify body is JSON, a JsonValue.
      posted.push((await request.json()) as JsonValue);
      return HttpResponse.json({ ok: true });
    }),
  );
  const chat = (
    <AgentChat paneId={agent.paneId} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={OPEN} revision={7} onBack={vi.fn()} onSelect={vi.fn()} />
  );
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: withHeaderHost(<><StatusLine />{chat}</>) }])} />);
  return posted;
}

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

const says = (text: string) => waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(text), { timeout: 5000 });

describe("AgentChat: a question that a digit alone answers", () => {
  it("is not called sent while the same question is still open", async () => {
    const posted = mount(POINTED);
    await userEvent.click(await screen.findByRole("button", { name: /Banana/ }));
    await waitFor(() => expect(screen.getByTestId("status")).not.toHaveTextContent(/^$/), { timeout: 5000 });
    expect(screen.getByTestId("status")).toHaveTextContent(t("chat.status.askUnknown"));
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ keys: ["2"] });
  });

  it("is called sent once the question left the screen", async () => {
    mount(DONE);
    await userEvent.click(await screen.findByRole("button", { name: /Banana/ }));
    await says(t("chat.status.sent"));
  });
});
