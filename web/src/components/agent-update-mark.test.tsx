import type { ComponentProps } from "react";
import { act, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetLocale, setLocale, whenLocaleReady } from "@/lib/i18n";
import { __resetOperatorCommands } from "@/lib/operator-config";
import type { AgentView } from "@/lib/types";
import { fixtureAgents, paneTextWithDraft } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentCard } from "./agent-card";
import { AgentChat } from "./agent-chat";
import { ThreadSidebar } from "./agent-sidebar";

// THE MARK OF A SESSION THAT RUNS AN OLDER AGENT THAN THE ONE INSTALLED (collie-8zf): a word on its rows, the version
// a restart brings in its header, and nothing at all without the fact.

vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  __resetOperatorCommands();
  __resetLocale();
});
afterEach(() => __resetLocale());

const plain: AgentView = fixtureAgents[0]!;
const older: AgentView = { ...plain, agentUpdate: { running: "2.1.355", installed: "2.1.357" } };

async function speak(locale: "en" | "it") {
  await act(async () => {
    setLocale(locale);
    await whenLocaleReady(locale);
  });
}

const badge = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-slot="agent-update-badge"]');
const note = (root: HTMLElement) => root.querySelector('[data-slot="pane-lines"] [data-slot="agent-update-note"]');

function renderChat(agent: AgentView) {
  const props: ComponentProps<typeof AgentChat> = {
    paneId: agent.paneId,
    agent,
    agents: [agent],
    shellPanes: [],
    tabs: [],
    text: paneTextWithDraft("recent pane output"),
    onBack: vi.fn(),
    onSelect: vi.fn(),
  };
  const router = createMemoryRouter([{ path: "/", element: withHeaderHost(<AgentChat {...props} />) }]);
  return render(<RouterProvider router={router} />).container;
}

const ROWS = [
  ["the card", (pane: AgentView) => <AgentCard agent={pane} onClick={vi.fn()} />],
  ["the flat row", (pane: AgentView) => <AgentCard agent={pane} onClick={vi.fn()} density="row" statusStyle="dot" />],
  ["the switcher row", (pane: AgentView) => <ThreadSidebar agents={[pane]} currentPaneKey="" onSelect={vi.fn()} />],
] as const;

describe.each(ROWS)("%s", (_name, row) => {
  it.each([
    ["en", "Restart"],
    ["it", "Riavvia"],
  ] as const)("says the word in %s, inside the row's own button", async (locale, word) => {
    await speak(locale);
    const { container } = render(row(older));
    expect(badge(container)?.textContent).toBe(word);
    expect(screen.getByRole("button", { name: new RegExp(word) })).toContainElement(badge(container));
  });

  it("draws nothing without the fact, and is otherwise the same row", () => {
    const without = render(row(plain));
    expect(badge(without.container)).toBeNull();
    const html = without.container.innerHTML;
    without.unmount();
    const withMark = render(row(older));
    badge(withMark.container)!.remove();
    // The mark is one added element: the status, the name and every class around them stay.
    expect(withMark.container.innerHTML).toBe(html);
  });
});

describe("the pane header", () => {
  it.each([
    ["en", "Restart for 2.1.357", "Runs 2.1.355, 2.1.357 is installed."],
    ["it", "Riavvia per 2.1.357", "Esegue la 2.1.355, \u00e8 installata la 2.1.357."],
  ] as const)("names the installed version, and both to a screen reader, in %s", async (locale, words, detail) => {
    await speak(locale);
    const el = note(renderChat(older));
    expect(el?.firstChild?.textContent).toBe(words);
    expect(el?.querySelector(".sr-only")?.textContent).toContain(detail);
  });

  it("is text and no control", () => {
    const el = note(renderChat(older));
    expect(el?.closest("button, a")).toBeNull();
    expect(el?.querySelector("button, a")).toBeNull();
  });

  it("draws nothing without the fact", () => {
    expect(note(renderChat(plain))).toBeNull();
  });
});
