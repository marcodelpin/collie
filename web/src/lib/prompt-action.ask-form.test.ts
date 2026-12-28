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
  header = "Target";
  /** Reads that still paint the pointer on the field beside the one on an option: another half redraw. */
  doubleReads = 0;

  text(): string {
    const on = this.pointer === FIELD;
    const row = (n: number, label: string) => `  ${this.pointer === n || (n === FIELD && this.doubleReads > 0) ? "\u276f" : " "} ${n}. ${label}`;
    return [
      "\u25cf One question before I go on.",
      "\u2500".repeat(80),
      `  Ask \u00b7 ${this.header}`,
      "",
      `  ${this.question}`,
      ...OPTIONS.flatMap((label, i) => [row(i + 1, label), `       About ${label}`]),
      row(FIELD, this.rows[0] ?? "Type something else"),
      ...this.rows.slice(1).map((r) => (r === "" ? "" : `       ${r}`)),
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
      else {
        // An option's digit answers by itself (2.1.358); the empty text row's digit only moves the pointer there.
        this.pointer = Number(key);
        if (this.pointer !== FIELD) this.answered = OPTIONS[this.pointer - 1]!;
      }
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
    const text = blank ? pane.text().replace("\u276f", " ") : pane.text();
    if (pane.doubleReads > 0) pane.doubleReads--;
    return { paneId: "w1:p1", text, truncated: false, revision: 5 };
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
  it("field empty: one Up off the row, then the option's digit", async () => {
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "2"]);
    expect(pane.answered).toBe("Production");
    expect(pane.rows).toEqual([]);
  });

  it("field holding text: the same keys, and the text is left as it was", async () => {
    pane.rows = ["only after lunch"];
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[0]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "1"]);
    expect(pane.answered).toBe("Staging");
    expect(pane.rows).toEqual(["only after lunch"]);
  });

  it("text on three rows: an Up for each row the caret crosses, and still no digit before the pointer left", async () => {
    pane.rows = ["first row of it", "second row of it", "third row of it"];
    pane.caret = 2;
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[2]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "Up", "Up", "3"]);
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
    expect(pane.keys).toEqual(["Up", "2"]);
  });

  it("a read with the pointer on an option AND on the field is not proof: no digit on that read", async () => {
    pane.rows = ["draft"];
    pane.desk = (key) => {
      if (key === "Up") pane.doubleReads = 2;
    };
    const prompt = model();
    const reads = vi.mocked(fetchPane).mock.calls.length;
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "2"]);
    // The entry guard's read, the two half redraws, then the read that shows the field without the pointer.
    expect(vi.mocked(fetchPane).mock.calls.length - reads).toBe(4);
  });

  it("the field keeps the pointer beside an option's: no digit and no Enter at all", async () => {
    pane.rows = ["draft"];
    pane.desk = (key) => {
      if (key === "Up") pane.doubleReads = 999;
    };
    const prompt = model();
    expect((await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).status).toBe("changed");
    expect(pane.keys).toEqual(["Up"]);
  });

  it("the same question under another `Ask` header takes its place: no digit goes out", async () => {
    pane.desk = () => {
      pane.header = "Production";
    };
    const prompt = model();
    expect((await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).status).toBe("changed");
    expect(pane.keys).toEqual(["Up"]);
    expect(pane.answered).toBeNull();
  });

  it.each([
    ["between its rows", ["first", "", "third"]],
    ["at its end", ["first", "", ""]],
  ])("blank rows of the answer %s count: an Up for each", async (_, rows) => {
    pane.rows = [...rows];
    pane.caret = 2;
    const prompt = model();
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[0]! })).toEqual({ status: "sent" });
    expect(pane.keys).toEqual(["Up", "Up", "Up", "1"]);
    expect(pane.rows).toEqual(rows);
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

  it("a text of three rows: a round for each, whichever row the caret is on", async () => {
    for (const caret of [0, 1, 2]) {
      pane = new AskPane();
      pane.rows = ["old words here", "more old words", "the last old words"];
      pane.caret = caret;
      expect(await submitPromptFeedback({ ...base, prompt: model(), text: "Ask me on Monday" }), `caret ${caret}`).toEqual({ status: "sent" });
      expect(pane.answered).toBe("Ask me on Monday");
    }
  });

  it.each([
    ["once it is empty", ["old words"], ["Wait until Friday"]],
    ["in fewer words than it held", ["a long sentence of old words"], ["Wait"]],
    ["after what is left", ["old words", "more words"], ["old words, wait until Friday"]],
  ])("the desk types new words into the field %s: they are not cleared, nothing is sent", async (_, held, typed) => {
    pane.rows = [...held];
    pane.caret = held.length - 1;
    pane.desk = (key) => {
      if (key === "ctrl+k") pane.rows = [...typed];
    };
    expect((await submitPromptFeedback({ ...base, prompt: model(), text: "Monday" })).status).toBe("changed");
    expect(pane.keys).toEqual(["ctrl+u", "ctrl+k"]);
    expect(pane.rows).toEqual(typed);
    expect(sendReply).not.toHaveBeenCalled();
    expect(pane.answered).toBeNull();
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
