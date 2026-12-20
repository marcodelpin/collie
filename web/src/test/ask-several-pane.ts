// A small model of Claude Code 2.1.353's AskUserQuestion form with SEVERAL questions, for the action
// tests: it draws the screen and takes keys the way the real one was measured to (2026-12-20,
// grammar/ASK_FIELD_NOTES.md). It is a pane and not a list of reads, because the property under test is
// WHERE each key lands: which question it answered, and what a second key would have done.
//
//  - A digit on a pick-one question answers it and goes to the next tab. On a pick-many question it
//    toggles its row. With the pointer on the text row it is typed into the text.
//  - Enter answers the pointed option of a pick-one question, toggles the pointed row of a pick-many one,
//    goes on from `Next`, and submits the text on a pick-one text row that holds some.
//  - Left and Right switch tabs, except on the text row, where they move the caret.
//  - The review screen takes `1` (submit) and `2` (cancel); Esc cancels everything.

const POINTER = "\u276f";
const TICK = "\u2714";
const ARROWS = "\u2191/\u2193 to navigate";
const TABS = "\u2190/\u2192 to switch";
const DOT = " \u00b7 ";

export interface SeveralQuestion {
  header: string;
  question: string;
  options: string[];
  many?: boolean;
}

interface Held {
  /** The option answered (pick one), from 1; 0 for none. */
  pick: number;
  ticks: Set<number>;
  /** The text row's rows of text. */
  text: string[];
  textTicked: boolean;
  typedAnswer: boolean;
}

export class SeveralPane {
  tab = 0;
  /** The pointed row, from 1; options, then the text row, then `Next` on a pick-many question. */
  pointer = 1;
  caret = 0;
  held: Held[];
  keys: string[] = [];
  /** Each answer or toggle, as `<header>: <what>`, in order. The evidence of where a key landed. */
  log: string[] = [];
  outcome: "open" | "submitted" | "cancelled" = "open";
  /** Runs after each key, for a person at the desk. */
  desk: (key: string) => void = () => {};
  /** Reads that still show the screen as it was before the last key. */
  lag = 0;
  private shown = "";

  readonly questions: SeveralQuestion[];
  readonly width: number;

  constructor(questions: SeveralQuestion[], width = 80) {
    this.questions = questions;
    this.width = width;
    this.held = questions.map(() => ({ pick: 0, ticks: new Set<number>(), text: [], textTicked: false, typedAnswer: false }));
  }

  get onReview(): boolean {
    return this.tab === this.questions.length;
  }

  private get q(): SeveralQuestion {
    return this.questions[this.tab]!;
  }

  private get h(): Held {
    return this.held[this.tab]!;
  }

  /** The text row's number: one past the options. */
  get field(): number {
    return this.q.options.length + 1;
  }

  private answered(i: number): boolean {
    const h = this.held[i]!;
    return this.questions[i]!.many ? h.ticks.size > 0 || h.textTicked : h.pick > 0 || h.typedAnswer;
  }

  /** What the form would submit, one entry per question; "" for none. */
  answers(): string[] {
    return this.questions.map((q, i) => {
      const h = this.held[i]!;
      if (!q.many) return h.typedAnswer ? h.text.join(" ") : (q.options[h.pick - 1] ?? "");
      return [...q.options.filter((_, k) => h.ticks.has(k + 1)), ...(h.textTicked ? [h.text.join(" ")] : [])].join(", ");
    });
  }

  /** The header row, the current tab in reverse video as the real screen paints it. */
  private header(styled: boolean): string {
    const tab = (label: string, current: boolean) => (current && styled ? `\u001b[7m ${label} \u001b[0m` : ` ${label} `);
    const tabs = this.questions.map((q, i) => tab(this.answered(i) ? `${q.header} ${TICK}` : q.header, i === this.tab));
    return `  Ask ${[...tabs, tab("Submit", this.onReview)].join(" ")}`;
  }

  /** The screen as a read returns it. */
  text(): string {
    if (this.lag > 0) {
      this.lag--;
      return this.shown;
    }
    this.shown = this.draw();
    return this.shown;
  }

  draw(styled = true): string {
    if (this.outcome !== "open") return "\u25cf Done.";
    const rows = ["\u25cf Some questions before I go on.", "\u2500".repeat(this.width), this.header(styled), ""];
    if (this.onReview) {
      const answers = this.answers();
      this.questions.forEach((q, i) => rows.push(`  ${`${q.header}:`.padEnd(8)}${answers[i]}`));
      rows.push("", this.row(1, "Submit answers"), this.row(2, "Cancel"), "", `  ${[ARROWS, TABS, "enter to select", "esc to cancel"].join(DOT)}`);
      return rows.join("\n");
    }
    const { q, h } = this;
    rows.push(`  ${q.question}`);
    q.options.forEach((label, i) => {
      const box = q.many ? `[${h.ticks.has(i + 1) ? TICK : " "}] ` : "";
      rows.push(this.row(i + 1, box + label), `${" ".repeat(q.many ? 11 : 7)}About ${label}`);
    });
    const box = q.many ? `[${h.textTicked ? TICK : " "}] ` : "";
    rows.push(this.row(this.field, box + (h.text[0] ?? "Type something else")));
    for (const more of h.text.slice(1)) rows.push(`${" ".repeat(q.many ? 11 : 7)}${more}`);
    if (q.many) rows.push(this.pointer === this.field + 1 ? `  ${POINTER}    Next` : "       Next");
    rows.push("", `  ${this.footer().join(DOT)}`);
    return rows.join("\n");
  }

  private row(n: number, label: string): string {
    return `  ${this.pointer === n ? POINTER : " "} ${n}. ${label}`;
  }

  private footer(): string[] {
    const { many } = this.q;
    const on = this.pointer === this.field;
    if (on) return [ARROWS, many ? "enter to confirm" : "enter to submit", "ctrl+g to edit in Vim", "esc to cancel"];
    if (many && this.pointer > this.field) return [ARROWS, "enter to confirm", "esc to cancel"];
    return [ARROWS, TABS, many ? "space to toggle" : "enter to select", "esc to cancel"];
  }

  private go(tab: number): void {
    this.tab = Math.max(0, Math.min(this.questions.length, tab));
    this.pointer = 1;
    this.caret = 0;
  }

  /** Whether the rows a key was bound to are on the screen now, as the bridge checks before it sends. */
  shows(rows: string): boolean {
    return trimRows(this.draw(false)).includes(trimRows(rows));
  }

  press(key: string): void {
    this.keys.push(key);
    if (this.outcome === "open") this.apply(key);
    this.desk(key);
  }

  /** A paste into the pane, without Enter. */
  paste(text: string): void {
    if (this.onReview || this.pointer !== this.field) return;
    const { h } = this;
    const at = Math.min(this.caret, Math.max(0, h.text.length - 1));
    h.text[at] = (h.text[at] ?? "") + text;
    if (this.q.many) h.textTicked = true;
  }

  private apply(key: string): void {
    if (key === "Escape") {
      this.outcome = "cancelled";
      return;
    }
    const on = !this.onReview && this.pointer === this.field;
    if (key === "Left" || key === "Right") {
      if (!on) this.go(this.tab + (key === "Right" ? 1 : -1));
      return;
    }
    if (this.onReview) {
      const pick = key === "Enter" ? this.pointer : Number(key);
      if (key === "Up" || key === "Down") this.pointer = key === "Up" ? 1 : 2;
      else if (pick === 1) this.outcome = "submitted";
      else if (pick === 2) this.outcome = "cancelled";
      return;
    }
    const { q, h } = this;
    const last = q.many ? this.field + 1 : this.field;
    if (key === "Up") {
      if (on && this.caret > 0) this.caret--;
      else this.pointer = Math.max(1, this.pointer - 1);
      return;
    }
    if (key === "Down") {
      if (on && this.caret < h.text.length - 1) this.caret++;
      else this.pointer = Math.min(last, this.pointer + 1);
      return;
    }
    if (key === "ctrl+u") {
      if (!on) return;
      h.text.splice(this.caret, 1);
      this.caret = Math.max(0, this.caret - 1);
      if (h.text.length === 0) h.textTicked = false;
      return;
    }
    if (key === "Enter") this.enter(on);
    else if (/^\d$/.test(key)) this.digit(Number(key), on);
  }

  private enter(on: boolean): void {
    const { q, h } = this;
    if (q.many) {
      if (this.pointer > this.field) this.go(this.tab + 1);
      else if (on) h.textTicked = !h.textTicked;
      else this.toggle(this.pointer);
      return;
    }
    if (!on) this.answer(this.pointer);
    else if (h.text.length > 0) this.submitText();
  }

  private digit(n: number, on: boolean): void {
    const { q, h } = this;
    if (on) {
      h.text[this.caret] = (h.text[this.caret] ?? "") + String(n);
      return;
    }
    if (n > this.field) return;
    if (q.many) {
      // Measured on the older forms: with the pointer on the advance row a digit does nothing.
      if (this.pointer <= this.field) this.toggle(n);
      return;
    }
    if (n < this.field) this.answer(n);
    else if (h.text.length > 0) this.submitText();
    else this.pointer = this.field;
  }

  private answer(n: number): void {
    this.h.pick = n;
    this.h.typedAnswer = false;
    this.log.push(`${this.q.header}: ${this.q.options[n - 1]}`);
    this.go(this.tab + 1);
  }

  private submitText(): void {
    this.h.pick = 0;
    this.h.typedAnswer = true;
    this.log.push(`${this.q.header}: "${this.h.text.join(" ")}"`);
    this.go(this.tab + 1);
  }

  private toggle(n: number): void {
    const { q, h } = this;
    if (n === this.field) {
      h.textTicked = !h.textTicked;
      this.log.push(`${q.header}: text ${h.textTicked ? "on" : "off"}`);
      return;
    }
    if (h.ticks.has(n)) h.ticks.delete(n);
    else h.ticks.add(n);
    this.log.push(`${q.header}: ${q.options[n - 1]} ${h.ticks.has(n) ? "on" : "off"}`);
  }
}

/** The rows with their trailing blanks cut, as the bridge compares them. */
function trimRows(text: string): string {
  return text.split("\n").map((row) => row.trimEnd()).join("\n");
}
