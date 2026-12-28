import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseAnsi } from "@/lib/ansi";
import * as api from "@/lib/api";
import { splitLines } from "@/lib/blocks";
import { detectPromptSelect } from "@/lib/harness/claude/prompt-select";
import { submitPromptOption } from "@/lib/prompt-action";
import type { PaneSnapshot } from "@/lib/types";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof api>()),
  fetchPane: vi.fn(),
  sendReply: vi.fn(),
  sendKeys: vi.fn(),
}));
const mockFetchPane = vi.mocked(api.fetchPane);
const mockSendReply = vi.mocked(api.sendReply);
const mockSendKeys = vi.mocked(api.sendKeys);

// The 2.1.299 single question, drawn on a pane of 40 columns: its footer takes two rows, and the editor hint
// that Claude prints only while the pointer is on the field moves where the footer breaks (collie-9r3 F4).
const COLS = 40;
const PANES = join(import.meta.dirname, "..", "fixtures", "panes");
const ESC = String.fromCodePoint(27);
const STYLE = new RegExp(`${ESC}\\[[0-9;:]*m`, "g");

function narrow(text: string): string {
  return text.replace(STYLE, "").split("\n").flatMap(wrapped).join("\n");
}

/** One row as a terminal of {@link COLS} columns draws it: broken at a space, a rule cut, a long word split. */
function wrapped(row: string): string[] {
  if (row.length <= COLS) return [row];
  if (/^\u2500+/.test(row)) return [row.slice(0, COLS)];
  const indent = /^ {5}/.test(row) || /^. \d\. /.test(row) ? "     " : "";
  const space = row.lastIndexOf(" ", COLS);
  const at = space > indent.length + 5 ? space : COLS;
  return [row.slice(0, at), ...wrapped(indent + row.slice(at).trimStart())];
}

const capture = (name: string) =>
  narrow(readFileSync(join(PANES, `claude--v2299-ask-field-single-${name}.txt`), "utf8"));
const detect = (text: string) => detectPromptSelect(splitLines(parseAnsi(text)))!;
const paneWith = (text: string) => ({ text, agent: null }) as unknown as PaneSnapshot;
const base = { paneId: "w1:p1", requestedLines: 600, detectedRevision: 5, agent: "claude", sleep: () => Promise.resolve() };
const keysSent = () => mockSendKeys.mock.calls.map((c) => c[1]);

beforeEach(() => {
  vi.clearAllMocks();
  mockSendKeys.mockResolvedValue({ ok: true });
  mockSendReply.mockResolvedValue({ ok: true });
});

describe("the answer field of a single question at 40 columns", () => {
  const onField = capture("focused-typed");
  const offRow = capture("typed-off-row");

  it("wraps the footer, with the editor hint across the break or gone", () => {
    expect(onField).toMatch(/Enter to select[^\n]*\n[^]*ctrl\+g to edit in Notepad[^]*cancel/);
    expect(offRow).toMatch(/Enter to select.*\n.*cancel/);
    expect(offRow).not.toContain("ctrl+g");
  });

  it("is one dialog with the pointer on the field and off it", () => {
    expect(detect(offRow).coreSignature).toBe(detect(onField).coreSignature);
  });

  it("another option still makes it another dialog", () => {
    expect(detect(offRow.replace("2. Green", "2. Olive")).coreSignature).not.toBe(detect(onField).coreSignature);
  });

  it("a tap on an option leaves the filled field and answers", async () => {
    mockFetchPane.mockResolvedValueOnce(paneWith(onField)).mockResolvedValue(paneWith(offRow));
    const prompt = detect(onField);
    expect(await submitPromptOption({ ...base, prompt, option: prompt.options[1]! })).toEqual({ status: "sent" });
    expect(keysSent().flat()).toEqual(["Up", "2", "Enter"]);
  });
});
