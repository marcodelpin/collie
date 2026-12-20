import { beforeEach, describe, expect, it, vi } from "vitest";

// One tap on a form with several questions (Claude Code 2.1.353) answers the question on the card and no
// other. The pane is a model of the real form (test/ask-several-pane.ts): the digit answers and goes to the
// next question, so the test is about what the NEXT key would have hit.
vi.mock("./api", () => ({ fetchPane: vi.fn(), sendKeys: vi.fn(), sendReply: vi.fn() }));

import { fetchPane, sendKeys } from "./api";
import { parseAnsi } from "./ansi";
import { splitLines, type Block } from "./blocks";
import { buildBlocks } from "./harness";
import { submitMultiSelectIntent, type MultiSelectIntent } from "./multi-select-action";
import { submitPromptOption } from "./prompt-action";
import { submitWizardKeys } from "./wizard-action";
import { SeveralPane } from "../test/ask-several-pane";

let pane: SeveralPane;
const base = { paneId: "w1:p1", requestedLines: 600, detectedRevision: 5, agent: "claude", sleep: async () => {} };

const cardOf = (p: SeveralPane): Block => buildBlocks(splitLines(parseAnsi(p.draw())), { agent: "claude" }).find((b) => b.kind !== "raw")!;

/** Send `keys` from the wizard card on the screen: an arrow, or a button of the review. */
async function wizardKeys(keys: string[], card = cardOf(pane)) {
  if (card.kind !== "wizard") throw new Error(`not a wizard: ${card.kind}`);
  return submitWizardKeys({ ...base, wizard: card.wizard, keys });
}

/** One intent of the pick-many card. */
async function multi(intent: MultiSelectIntent, card = cardOf(pane)) {
  if (card.kind !== "multi-select") throw new Error(`not a multi-select: ${card.kind}`);
  return submitMultiSelectIntent({ ...base, multi: card.multi, intent });
}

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
  vi.mocked(sendKeys).mockReset().mockImplementation(async (_id, keys, _scope, expected) => {
    if (typeof expected === "string" && !pane.shows(expected)) return { ok: false, code: "prompt_changed" } as never;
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

/** The form of the captures: pick one, pick many, pick one. */
const mixed = () =>
  new SeveralPane([
    { header: "Color", question: "Which color?", options: ["Red", "Green"] },
    { header: "Size", question: "Which sizes?", options: ["Small", "Large"], many: true },
    { header: "Day", question: "Which day?", options: ["Monday", "Friday"] },
  ]);

describe("the whole form from the cards", () => {
  beforeEach(() => {
    pane = mixed();
  });

  it("pick one, pick many, Next, pick one, submit: each tap does its one thing", async () => {
    expect(await tap(cardOf(pane), 1)).toEqual({ status: "sent" });
    expect(await multi({ kind: "toggle", n: 1 })).toEqual({ status: "sent" });
    expect(await multi({ kind: "toggle", n: 2 })).toEqual({ status: "sent" });
    expect(pane.tab).toBe(1);
    expect(await multi({ kind: "advance" })).toEqual({ status: "sent" });
    expect(pane.tab).toBe(2);
    expect(await tap(cardOf(pane), 0)).toEqual({ status: "sent" });
    expect(pane.onReview).toBe(true);
    expect(pane.outcome).toBe("open");
    expect(await wizardKeys(["1"])).toEqual({ status: "sent" });
    expect(pane.outcome).toBe("submitted");
    expect(pane.keys).toEqual(["2", "1", "2", "Down", "Down", "Down", "Enter", "1", "1"]);
    expect(pane.answers()).toEqual(["Green", "Small, Large", "Monday"]);
  });

  it("the arrows go from question to question, and answer nothing", async () => {
    expect(await wizardKeys(["Right"])).toEqual({ status: "sent" });
    expect(await multi({ kind: "nav", keys: ["Right"] })).toEqual({ status: "sent" });
    expect(await wizardKeys(["Left"])).toEqual({ status: "sent" });
    expect(pane.tab).toBe(1);
    expect(pane.log).toEqual([]);
  });

  it("the review cancels with its own button, and an old review is refused", async () => {
    pane.tab = 3;
    const old = cardOf(pane);
    pane.held[0]!.pick = 2;
    expect((await wizardKeys(["1"], old)).status).toBe("changed");
    expect(pane.outcome).toBe("open");
    expect(await wizardKeys(["2"])).toEqual({ status: "sent" });
    expect(pane.outcome).toBe("cancelled");
  });

  it("the walk to Next stops, with no Enter, when the question changes on the way", async () => {
    pane.tab = 1;
    const card = cardOf(pane);
    // Someone at the desk presses Right after the second Down.
    pane.desk = () => {
      if (pane.keys.length === 2) pane.tab = 2;
    };
    expect((await multi({ kind: "advance" }, card)).status).toBe("changed");
    expect(pane.keys).toEqual(["Down", "Down"]);
    expect(pane.log).toEqual([]);
  });

  it("the walk to Next stops when the next question has the very same words", async () => {
    const many = { question: "Which ones?", options: ["One", "Two"], many: true };
    pane = new SeveralPane([{ header: "Keep", ...many }, { header: "Delete", ...many }]);
    const card = cardOf(pane);
    pane.desk = () => {
      if (pane.keys.length === 1) pane.tab = 1;
    };
    expect((await multi({ kind: "advance" }, card)).status).toBe("changed");
    expect(pane.keys).toEqual(["Down"]);
  });

  it("the Enter on Next is bound to the read that showed the pointer there", async () => {
    pane.tab = 1;
    const card = cardOf(pane);
    // The read shows the pointer on Next; before the Enter arrives the desk has gone on to the next question.
    vi.mocked(fetchPane).mockImplementation(async () => {
      const text = pane.text();
      if (pane.tab === 1 && pane.pointer === 4) {
        pane.tab = 2;
        pane.pointer = 1;
      }
      return { paneId: "w1:p1", text, revision: 5 } as never;
    });
    expect((await multi({ kind: "advance" }, card)).status).toBe("changed");
    expect(pane.keys).not.toContain("Enter");
    expect(pane.log).toEqual([]);
  });

  it("a box ticked at the desk since the card was drawn refuses the tap", async () => {
    pane.tab = 1;
    const card = cardOf(pane);
    pane.held[1]!.ticks.add(1);
    expect((await multi({ kind: "toggle", n: 1 }, card)).status).toBe("changed");
    expect(pane.keys).toEqual([]);
  });
});
