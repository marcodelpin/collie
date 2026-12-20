import { beforeEach, describe, expect, it, vi } from "vitest";

// The pick-one ask form with the pointer on its free-text row (Claude Code 2.1.35x): which keys each
// action sends. The pane is a small model of the dialog, not a list of reads, because the property is
// about the KEY and where it lands: with the pointer on the text row a digit is typed into the field.
vi.mock("./api", () => ({ fetchPane: vi.fn(), sendKeys: vi.fn(), sendReply: vi.fn() }));

import { fetchPane, sendKeys, sendReply } from "./api";
import { parseAnsi } from "./ansi";
import { splitLines } from "./blocks";
import { detectPromptSelect } from "./harness/claude/prompt-select";
import { submitPromptFeedback, submitPromptOption } from "./prompt-action";

const OPTIONS = ["Staging", "Production", "Neither for now"];
const FIELD = OPTIONS.length + 1;

/** The dialog: where the pointer is, what the field holds (one string per visual row), what it answered. */
class AskPane {
  pointer = FIELD;
  rows: string[] = [];
  /** The visual row of the field the caret is on. */
  caret = 0;
  answered: string | null = null;
  keys: string[] = [];
  /** Runs after each key, for a person at the desk. */
  desk: (key: string) => void = () => {};
  deaf = false;
  /** Reads that show no pointer at all: a redraw caught half way. */
  blankReads = 0;
  question = "Where should the job run first?";

  text(): string {
    const row = (n: number, label: string) => `  ${this.pointer === n ? "\u276f" : " "} ${n}. ${label}`;
    const on = this.pointer === FIELD;
    return [
      "\u25cf One question before I go on.",
      "\u2500".repeat(80),
      "  Ask \u00b7 Target",
      "",
      `  ${this.question}`,
      ...OPTIONS.flatMap((label, i) => [row(i + 1, label), `       About ${label}`]),
      row(FIELD, this.rows[0] ?? "Type something else"),
      ...this.rows.slice(1).map((r) => `       ${r}`),
      "",
      on ? "  \u2191/\u2193 to navigate \u00b7 enter to submit \u00b7 ctrl+g to edit in Vim \u00b7 esc to cancel" : "  \u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel",
    ].join("\n");
  }

  press(key: string): void {
    this.keys.push(key);
    if (!this.deaf) this.apply(key);
    this.desk(key);
  }

  private apply(key: string): void {
    const on = this.pointer === FIELD;
    if (key === "Up") {
      if (on && this.caret > 0) this.caret--;
      else this.pointer = Math.max(1, this.pointer - 1);
    } else if (key === "Down") {
      if (!on) this.pointer++;
    } else if (key === "ctrl+u") {
      this.rows.splice(this.caret, 1);
      this.caret = Math.max(0, this.caret - 1);
    } else if (/^\d$/.test(key)) {
      if (on) this.rows = [...this.rows.slice(0, -1), (this.rows.at(-1) ?? "") + key];
      else this.pointer = Number(key);
    } else if (key === "Enter") {
      this.answered = on ? this.rows.join(" ") : OPTIONS[this.pointer - 1]!;
    }
  }
}

let pane: AskPane;
const model = () => detectPromptSelect(splitLines(parseAnsi(pane.text())))!;
const base = { paneId: "w1:p1", requestedLines: 600, detectedRevision: 5, agent: "claude", sleep: async () => {} };

beforeEach(() => {
  pane = new AskPane();
  vi.mocked(fetchPane).mockReset().mockImplementation(async () => {
    const blank = pane.blankReads > 0;
    if (blank) pane.blankReads--;
    return { paneId: "w1:p1", text: blank ? pane.text().replace("\u276f", " ") : pane.text(), truncated: false, revision: 5 };
  });
  vi.mocked(sendReply).mockReset().mockImplementation(async (_pane, text) => {
    if (pane.pointer === FIELD) pane.rows = [text];
    return { ok: true };
  });
  // The bridge writes only where the bound region is still on the screen.
  vi.mocked(sendKeys).mockReset().mockImplementation(async (_pane, keys, _scope, region) => {
    if (region === undefined || ![region].flat().every((part) => pane.text().includes(part))) return { ok: false, code: "prompt_changed", error: "changed" };
    for (const key of keys) pane.press(key);
    return { ok: true };
  });
});

describe("picking an option while the pointer is on the free-text row", () => {
  it("field empty: one Up off the row, then the option's digit and Enter", async () => {
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "2", "Enter"]);
    expect(pane.answered).toBe("Production");
    expect(pane.rows).toEqual([]);
  });

  it("field holding text: the same keys, and the text is left as it was", async () => {
    pane.rows = ["only after lunch"];
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[0]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "1", "Enter"]);
    expect(pane.answered).toBe("Staging");
    expect(pane.rows).toEqual(["only after lunch"]);
  });

  it("text on three rows: an Up for each row the caret crosses, and still no digit before the pointer left", async () => {
    pane.rows = ["first row of it", "second row of it", "third row of it"];
    pane.caret = 2;
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[2]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "Up", "Up", "3", "Enter"]);
    expect(pane.rows).toEqual(["first row of it", "second row of it", "third row of it"]);
  });

  it("the pointer never leaves: no digit and no Enter go out", async () => {
    pane.deaf = true;
    pane.rows = ["half a sentence"];
    const prompt = model();
    expect((await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).status).toBe("changed");
    expect(pane.keys).toEqual(["Up"]);
  });

  it("a read that shows no pointer anywhere proves nothing: it reads again before the digit", async () => {
    pane.desk = (key) => {
      if (key === "Up") pane.blankReads = 1;
    };
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "2", "Enter"]);
  });

  it("the desk types while the pointer leaves: no digit goes out", async () => {
    pane.rows = ["half"];
    pane.desk = () => {
      pane.rows = ["half a sentence"];
    };
    const prompt = model();
    expect((await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).status).toBe("changed");
    expect(pane.keys).toEqual(["Up"]);
  });

  it("another question takes its place: no digit goes out", async () => {
    pane.desk = () => {
      pane.question = "Which day should it run?";
    };
    const prompt = model();
    expect((await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).status).toBe("changed");
    expect(pane.keys).toEqual(["Up"]);
  });

  it("the screen moved before the tap: nothing is sent", async () => {
    const prompt = model();
    pane.rows = ["typed since"];
    expect((await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).status).toBe("changed");
    expect(pane.keys).toEqual([]);
  });
});

describe("writing the free-text answer", () => {
  it("pointer on the empty row: the text, then one Enter", async () => {
    expect(await submitPromptFeedback({ ...base, prompt: model(), text: "Ask me on Monday" })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Enter"]);
    expect(pane.answered).toBe("Ask me on Monday");
  });

  it("pointer on a row holding text: cleared, typed, one Enter", async () => {
    pane.rows = ["old words"];
    expect(await submitPromptFeedback({ ...base, prompt: model(), text: "Ask me on Monday" })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["ctrl+u", "ctrl+k", "Enter"]);
    expect(pane.answered).toBe("Ask me on Monday");
  });

  it("pointer on an option, field empty: the field's digit, the text, one Enter", async () => {
    pane.pointer = 1;
    expect(await submitPromptFeedback({ ...base, prompt: model(), text: "Ask me on Monday" })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual([String(FIELD), "Enter"]);
    expect(pane.answered).toBe("Ask me on Monday");
  });

  it("pointer on an option, field holding text: walked to, never by its digit", async () => {
    pane.pointer = 2;
    pane.rows = ["old words"];
    expect(await submitPromptFeedback({ ...base, prompt: model(), text: "Ask me on Monday" })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Down", "Down", "ctrl+u", "ctrl+k", "Enter"]);
    expect(pane.answered).toBe("Ask me on Monday");
  });
});
