import { describe, expect, it } from "vitest";
import { isSameDraft, startsWithDraft } from "./same-draft";

const NOTE = "Here is a note:\n\n> Heads up\n> * one\n> * two";
const READ = "Here is a note:  > Heads up > * o ne > * two";

describe("same draft", () => {
  it("reads the box's joined rows and the phone's lines as one text", () => {
    expect(isSameDraft(NOTE, { draftText: READ })).toBe(true);
    expect(isSameDraft(`${NOTE}!`, { draftText: READ })).toBe(false);
    expect(isSameDraft("one", { draftText: READ })).toBe(false);
  });
  it("a cut or empty read proves nothing", () => {
    expect(isSameDraft(NOTE, { draftText: READ, draftCut: true }, NOTE)).toBe(false);
    expect(isSameDraft("", { draftText: " " })).toBe(false);
    expect(isSameDraft(NOTE, {})).toBe(false);
  });
  it("a box with no read is matched by what Take over copied, never against the bridge's own read", () => {
    expect(isSameDraft(NOTE, {}, NOTE)).toBe(true);
    expect(isSameDraft(NOTE, { draftText: "other" }, NOTE)).toBe(false);
  });
  it("an edited draft starts with the draft; another text does not", () => {
    expect(startsWithDraft(`${NOTE}\nplease do it`, { draftText: READ })).toBe(true);
    expect(startsWithDraft("please do it", { draftText: READ })).toBe(false);
    expect(startsWithDraft(NOTE, { draftText: READ, draftCut: true })).toBe(false);
  });
});
