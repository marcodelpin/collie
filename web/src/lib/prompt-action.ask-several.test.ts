import { beforeEach, describe, expect, it, vi } from "vitest";

// One tap on a form with several questions (Claude Code 2.1.353) answers the question on the card and no
// other. The pane is a model of the real form (test/ask-several-pane.ts): the digit answers and goes to the
// next question, so the test is about what the NEXT key would have hit.
vi.mock("./api", () => ({ fetchPane: vi.fn(), sendKeys: vi.fn(), sendReply: vi.fn() }));

import { fetchPane, sendKeys } from "./api";
import { parseAnsi } from "./ansi";
import { splitLines, type Block } from "./blocks";
import { buildBlocks } from "./harness";
import { submitPromptOption } from "./prompt-action";
import { submitWizardKeys } from "./wizard-action";
import { SeveralPane } from "../test/ask-several-pane";

let pane: SeveralPane;
const base = { paneId: "w1:p1", requestedLines: 600, detectedRevision: 5, agent: "claude", sleep: async () => {} };

const cardOf = (p: SeveralPane): Block => buildBlocks(splitLines(parseAnsi(p.draw())), { agent: "claude" }).find((b) => b.kind !== "raw")!;

/** Tap option `index` of the card `card`, by the action its kind uses. */
async function tap(card: Block, index: number) {
  if (card.kind === "prompt-select") return submitPromptOption({ ...base, prompt: card.prompt, option: card.prompt.options[index]! });
  if (card.kind === "wizard" && card.wizard.phase === "question") {
    return submitWizardKeys({ ...base, wizard: card.wizard, keys: card.wizard.options[index]!.keys });
  }
  throw new Error(`no options on ${card.kind}`);
}

beforeEach(() => {
  pane = new SeveralPane([
    { header: "Color", question: "Which color?", options: ["Red", "Green"] },
    { header: "Size", question: "Which size?", options: ["Small", "Large"] },
    { header: "Day", question: "Which day?", options: ["Monday", "Friday"] },
  ]);
  vi.mocked(fetchPane).mockReset().mockImplementation(async () => ({ paneId: "w1:p1", text: pane.text(), revision: 5 }) as never);
  vi.mocked(sendKeys).mockReset().mockImplementation(async (_id, keys) => {
    for (const key of keys) pane.press(key);
    return { ok: true } as never;
  });
});

describe("a tap on a form with several questions", () => {
  it("answers the question on the card and no other", async () => {
    expect(await tap(cardOf(pane), 1)).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["2"]);
    expect(pane.log).toEqual(["Color: Green"]);
    expect(pane.tab).toBe(1);
  });

  it("a second tap on the old card sends nothing: the form stands on the next question", async () => {
    const card = cardOf(pane);
    await tap(card, 1);
    expect((await tap(card, 1)).status).toBe("changed");
    expect(pane.log).toEqual(["Color: Green"]);
  });

  it("the same words under another tab are another question: the tap is refused", async () => {
    pane = new SeveralPane([
      { header: "Rename", question: "Go ahead?", options: ["Yes", "No"] },
      { header: "Delete", question: "Go ahead?", options: ["Yes", "No"] },
    ]);
    const card = cardOf(pane);
    // Someone at the desk switched the tab with an arrow: no check changed, only the marked tab did.
    pane.tab = 1;
    expect((await tap(card, 0)).status).toBe("changed");
    expect(pane.keys).toEqual([]);
  });
});
