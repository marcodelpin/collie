// A notice drawn above a live input box (the profile's `idle.notices`), in one of three shapes:
//
//  - the offer: a head row the profile names, up to three continuation rows indented by two spaces,
//    then the key block;
//  - the inline head: a head row that carries the first keys after its own text, then the rest of the
//    key block wrapped under it (`✦ Dismissed.   1: That was helpful   2: Not relevant`, `  0: Dismiss`);
//  - the explanation, only under a head the profile marks `body`: the head and its continuation rows,
//    a blank row, then up to sixty rows, each blank or indented by two spaces or more and none a key
//    row, then the key block.
//
// The key block is one to six rows of `<digit>: <label>` items, or of `<letter>: <label>` items under a
// head the profile marks `letters`. Every row of it but an inline head is indented by exactly two
// spaces, a row may hold a single key, and the whole block reads as one single-key row, as the modal
// cues read one. Under it only blank rows and rows the profile names (`idle.noticeGaps`) go down to the
// box's top edge. The harness reads its keys only when the box's whole value is one of those keys, so
// the box keeps the keys and a message of any other text goes in as typed.
//
// On a narrow pane (ADR 0210) a head may wrap onto up to two more rows, joined back only where the box's
// width forced the break, and a gap row may be items the profile names (`idle.noticeGapItems`), each
// printed whole or cut with "…" after its stem.
//
// The reader fails closed: any row out of that order, any key item that is not a digit (a letter under a
// `letters` head) and a label, a
// head the profile does not name, returns null, and the modal cues then read the rows as they always do.
//
// A head the profile gives a `keyRow` (a head too plain to stand alone: a `Heads up` head drawn with no
// glyph, indented by two spaces) is read only when no other head reads, and in one shape only: the
// head, up to three continuation rows, then the one key row that pattern matches, standing right over
// one gap row and the box's top edge. The gap row is blank, or one toast the head names (`gapToasts`,
// Claude Code's `\u2714 Update installed \u00b7 /restart to apply`) right-aligned to the box's edge. Such a notice
// is marked `keyRowOnly`: the cue reads leave out its key row, and its toast row when it has one, and
// nothing else ({@link noticeCueRows}), so a cue on its head, on a continuation row or anywhere around
// it is read as it would be with no notice there (and cues.ts `noticeOver` reads no notice at all where
// its head and continuation rows read as a dialog to the no-frame reader).
//
// Such a head may also name a `bodyKeyRow` (Claude Code's Learn more view of the same notice, keyed
// `1: Understood   2: Chat in main session   0: Dismiss`), read in one shape only: the head, up to three
// continuation rows, one blank row, one to {@link MAX_KEY_ROW_BODY_ROWS} body rows each indented by two
// spaces or more, one blank row, then the row that pattern matches over the same gap row and box. The
// notice is `keyRowOnly` as above, and its body rows are read by `noticeOver` as its head is.
//
// Pure, and it names no harness (no-harness-names.test.ts): the head comes from the profile.

import { displayWidth } from "../text-width";
import { isSingleKeyRow, keyRowItems } from "./key-row";
import type { NoticeGapItem, NoticeHead } from "./profile";

/** The most continuation rows a notice's text wraps onto under its head. */
const MAX_CONTINUATION_ROWS = 3;
/** The most rows a head wraps onto on a narrow pane, its own row included; these are not continuation rows. */
const MAX_HEAD_ROWS = 3;
/** Columns a wrap may leave unused at the right of a row: the notice's own margin inside the pane. */
const WRAP_SLACK = 2;
/** The most rows a key block wraps onto, an inline head's row included. */
const MAX_KEY_ROWS = 6;
/** The most rows between the continuation rows and the key block under a head the profile marks `body`. */
const MAX_BODY_ROWS = 60;
/** A continuation row, and a key row under the head: exactly two spaces, then text. */
const CONTINUATION = /^ {2}\S/u;
/** A body row that is not blank: two spaces or more, then text. */
const BODY_ROW = /^ {2,}\S/u;
/** One printed key: a digit, a colon, the label. */
const KEY_ITEM = /^(\d):\s*(\S(?:.*\S)?)$/u;
/** One printed key under a head the profile marks `letters`: a letter, a colon, the label. */
const LETTER_KEY_ITEM = /^([A-Za-z]):\s*(\S(?:.*\S)?)$/u;
/** A keyed item inside a label (`Learn more 2: Knew`): one letter or digit, then a colon or a parenthesis. */
const KEYED_IN_LABEL = /(?:^|\s)[A-Za-z0-9][:)]\s*\S/u;
/** The fewest spaces leading a toast on a `keyRow` head's gap row: more than the two every notice row is indented by. */
const TOAST_MIN_LEAD = 3;
/** The columns between a right-aligned toast's end and the end of the box's top edge, as Claude Code draws it (measured at 153, 160 and 234 columns). */
const TOAST_RIGHT_MARGIN = 2;
/** The most body rows between a `bodyKeyRow` head's blank rows: as many as Claude Code's Learn more view drew at 234 columns (6 and 7 rows, 2.1.351 and 2.1.350, 2026-12-17). */
const MAX_KEY_ROW_BODY_ROWS = 7;

/** One key the notice printed, as printed. */
export interface NoticeKey {
  readonly key: string;
  readonly label: string;
}

/** A notice read above the box. */
export interface AboveNotice {
  /** The head row. */
  readonly first: number;
  /** The last row of the key block. */
  readonly last: number;
  /** The last row before the box's top edge: the blank and gap rows under the key block belong to the notice. */
  readonly end: number;
  /** The head without its leading glyph (if any), and each continuation row, joined by one space. */
  readonly text: string;
  /** The keys of the whole key block, in the order it printed them, top row first. */
  readonly keys: readonly NoticeKey[];
  /** The rows between the continuation rows and the key block under a `body` head, blank rows at both edges left out; null when there are none. */
  readonly body: { readonly first: number; readonly last: number } | null;
  /** Read under a head the profile gives a `keyRow`: only the key row (`last`) is the notice's to the cue reads. */
  readonly keyRowOnly?: true;
  /** Read under a `keyRow` head over one of its `gapToasts` (row `end`) instead of a blank row: that row is the notice's to the cue reads too. */
  readonly gapToast?: true;
}

/** The rows of a notice every cue read leaves out, `first` to `last` inclusive. */
export interface NoticeCueRows {
  readonly first: number;
  readonly last: number;
}

/**
 * The rows of a notice every cue read leaves out: its key row alone for a notice read under a `keyRow`
 * head, with the toast row under it when one stands there ({@link AboveNotice.gapToast}), else the head
 * down to the last row over the box (`first` to `end`, a gap row included).
 */
export function noticeCueRows(notice: AboveNotice): NoticeCueRows {
  if (notice.keyRowOnly !== true) return { first: notice.first, last: notice.end };
  return { first: notice.last, last: notice.gapToast === true ? notice.end : notice.last };
}

/** The rows between a head and its key block, read. */
interface Span {
  readonly continuation: readonly string[];
  readonly body: AboveNotice["body"];
}

const compiled = new WeakMap<readonly NoticeHead[], readonly RegExp[]>();
const compiledGaps = new WeakMap<readonly string[], readonly RegExp[]>();
const compiledItems = new WeakMap<readonly NoticeGapItem[], RegExp>();

/** A head the profile gives a `keyRow`, compiled: the head row's pattern, its key row's, the key row it stands over after a body (null when it names none), and the toasts it may stand over. */
interface KeyRowHead {
  readonly head: RegExp;
  readonly keyRow: RegExp;
  readonly bodyKeyRow: RegExp | null;
  readonly gapToasts: readonly RegExp[];
}

/** A profile's notice heads split: the heads read in every shape, and the heads read over their key row only. */
interface SplitHeads {
  readonly heads: readonly NoticeHead[];
  readonly keyRowHeads: readonly KeyRowHead[];
}

const split = new WeakMap<readonly NoticeHead[], SplitHeads>();

function splitHeads(notices: readonly NoticeHead[]): SplitHeads {
  const known = split.get(notices);
  if (known !== undefined) return known;
  const read: SplitHeads = {
    heads: notices.filter((notice) => notice.keyRow === undefined),
    keyRowHeads: notices.flatMap((notice) =>
      notice.keyRow === undefined
        ? []
        : [
            {
              head: new RegExp(notice.head, "u"),
              keyRow: new RegExp(notice.keyRow, "u"),
              bodyKeyRow: notice.bodyKeyRow === undefined ? null : new RegExp(notice.bodyKeyRow, "u"),
              gapToasts: (notice.gapToasts ?? []).map((toast) => new RegExp(toast, "u")),
            },
          ],
    ),
  };
  split.set(notices, read);
  return read;
}

function headPatterns(notices: readonly NoticeHead[]): readonly RegExp[] {
  const known = compiled.get(notices);
  if (known !== undefined) return known;
  const patterns = notices.map((notice) => new RegExp(notice.head, "u"));
  compiled.set(notices, patterns);
  return patterns;
}

function gapPatterns(gaps: readonly string[]): readonly RegExp[] {
  const known = compiledGaps.get(gaps);
  if (known !== undefined) return known;
  const patterns = gaps.map((gap) => new RegExp(gap, "u"));
  compiledGaps.set(gaps, patterns);
  return patterns;
}

/** The items of one row of a key block, split as the modal cues split them; null when the row holds
 *  none, or one item is not `<digit>: <label>` (`<letter>: <label>` with `letters`), or its label holds
 *  another keyed item. */
function keyItems(text: string, letters: boolean): string[] | null {
  const items = keyRowItems(text);
  if (items.length === 0) return null;
  for (const item of items) {
    const match = (letters ? LETTER_KEY_ITEM : KEY_ITEM).exec(item);
    if (match === null || KEYED_IN_LABEL.test(match[2]!)) return null;
  }
  return items;
}

/** The block's keys, top row first; null when it holds no row or more than {@link MAX_KEY_ROWS}, or
 *  its items, joined, do not read as one single-key row. */
function blockKeys(block: readonly (readonly string[])[], letters: boolean): NoticeKey[] | null {
  if (block.length === 0 || block.length > MAX_KEY_ROWS) return null;
  const items = block.flat();
  if (!isSingleKeyRow(items.join("   "))) return null;
  return items.map((item) => {
    const match = (letters ? LETTER_KEY_ITEM : KEY_ITEM).exec(item)!;
    return { key: match[1]!, label: match[2]! };
  });
}

/** The head without its leading glyph (a leading non-alphanumeric symbol token, if any). */
function headText(text: string): string {
  return text.trim().replace(/^[^\p{L}\p{N}\s]+\s+/u, "");
}

/** A head row that carries keys after the head's match: its text up to the match's end, and those keys.
 *  A head the profile marks `letters` never carries digits, so it is not read here. */
function inlineHead(text: string, notices: readonly NoticeHead[]): { text: string; items: string[] } | null {
  for (const [i, head] of headPatterns(notices).entries()) {
    if (notices[i]!.letters === true) continue;
    const match = head.exec(text);
    if (match === null) continue;
    const end = match.index + match[0].length;
    const items = keyItems(text.slice(end), false);
    if (items !== null) return { text: headText(text.slice(0, end)), items };
  }
  return null;
}

/** A head found over a key block: its first row, its last row (the two differ when the pane wrapped it), and its text as one line. */
interface FoundHead {
  readonly first: number;
  readonly last: number;
  readonly text: string;
}

/**
 * The head that starts at `row`, as one line: the row itself when a head pattern matches it, else the
 * row joined with the continuation rows under it, up to {@link MAX_HEAD_ROWS} rows, until a pattern
 * matches. A row joins only when the row over it could not have held its first word within `width`:
 * that break is a wrap the pane forced, not one the text made. null when no head starts there.
 */
function headAt(texts: readonly string[], row: number, top: number, heads: readonly RegExp[], width: number): FoundHead | null {
  let text = texts[row]!.trimEnd();
  if (heads.some((head) => head.test(text))) return { first: row, last: row, text };
  if (width <= 0) return null;
  for (let next = row + 1; next <= top && next - row < MAX_HEAD_ROWS; next++) {
    const raw = texts[next]!.trimEnd();
    if (!CONTINUATION.test(raw) || isSingleKeyRow(raw)) return null;
    const word = raw.trim().split(/\s/u)[0]!;
    // Each break is checked on the row it ends: that row, as drawn, had no room left for the word.
    if (displayWidth(texts[next - 1]!.trimEnd()) + 1 + displayWidth(word) <= width - WRAP_SLACK) return null;
    text = `${text} ${raw.trim()}`;
    if (heads.some((head) => head.test(text))) return { first: row, last: next, text };
  }
  return null;
}

/** The nearest head at or over `top` ({@link headAt}), with only blank and indented rows between; null when there is none. */
function headRowOver(texts: readonly string[], top: number, heads: readonly RegExp[], width: number): FoundHead | null {
  for (let row = top; row >= 0 && top - row <= MAX_CONTINUATION_ROWS + MAX_BODY_ROWS; row--) {
    const head = headAt(texts, row, top, heads, width);
    if (head !== null) return head;
    const text = texts[row]!.trimEnd();
    if (text.length > 0 && !BODY_ROW.test(text)) return null;
  }
  return null;
}

/** The rows `first` onward under a `body` head: each blank or indented by two spaces or more, none a key row. */
function readBody(rows: readonly string[], first: number): AboveNotice["body"] | undefined {
  if (rows.length > MAX_BODY_ROWS) return undefined;
  const filled: number[] = [];
  for (const [i, text] of rows.entries()) {
    if (text.length === 0) continue;
    if (!BODY_ROW.test(text) || isSingleKeyRow(text)) return undefined;
    filled.push(first + i);
  }
  return filled.length === 0 ? null : { first: filled[0]!, last: filled.at(-1)! };
}

/** The rows between the head row `head` and the key block, read under the head's rules; null when they break them. */
function readSpan(texts: readonly string[], head: number, top: number, body: boolean): Span | null {
  const rows = texts.slice(head + 1, top + 1).map((text) => text.trimEnd());
  const continuation: string[] = [];
  for (const text of rows) {
    if (text.length === 0) break;
    if (!CONTINUATION.test(text) || isSingleKeyRow(text) || continuation.length === MAX_CONTINUATION_ROWS) return null;
    continuation.push(text.trim());
  }
  if (continuation.length === rows.length) return { continuation, body: null };
  if (!body) return null;
  const read = readBody(rows.slice(continuation.length), head + 1 + continuation.length);
  return read === undefined ? null : { continuation, body: read };
}

/** A token count as Claude Code prints it (`{n}` in a gap item's rest), whole and cut short. */
const COUNT = { whole: "\\d{1,3}(?:\\.\\d)?[km]?", cut: "\\d{0,3}(?:\\.\\d?)?[km]?" };
/** The most items a gap row joins with ` · `. */
const MAX_GAP_ITEMS = 3;

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** One gap item, whole or cut with "…" anywhere after its stem: the stem, then each start of the rest. */
function itemSource(item: NoticeGapItem): string {
  const pieces = item.rest.split("{n}");
  const whole = pieces.map(literal).join(COUNT.whole);
  const cuts: string[] = [];
  let done = "";
  for (const [i, piece] of pieces.entries()) {
    const chars = [...piece];
    for (let k = 0; k <= chars.length; k++) cuts.push(done + literal(chars.slice(0, k).join("")));
    done += literal(piece);
    if (i < pieces.length - 1) {
      cuts.push(done + COUNT.cut);
      done += COUNT.whole;
    }
  }
  return `${literal(item.stem)}(?:${whole}|(?:${cuts.join("|")})…)`;
}

/** A row of one to {@link MAX_GAP_ITEMS} gap items joined by ` · `, each whole or cut after its stem. */
function itemsPattern(items: readonly NoticeGapItem[]): RegExp {
  const known = compiledItems.get(items);
  if (known !== undefined) return known;
  const item = `(?:${items.map(itemSource).join("|")})`;
  const pattern = new RegExp(`^ *${item}(?: · ${item}){0,${String(MAX_GAP_ITEMS - 1)}}$`, "u");
  compiledItems.set(items, pattern);
  return pattern;
}

/** The last row over `boxTop` that is neither blank nor a row a pattern of `gaps` or a row of `items` matches; -1 when there is none. */
function lastRowOver(texts: readonly string[], boxTop: number, gaps: readonly string[], items: readonly NoticeGapItem[]): number {
  const gapRows = gapPatterns(gaps);
  const itemRow = items.length === 0 ? null : itemsPattern(items);
  const skipped = (text: string): boolean =>
    text.trim().length === 0 || gapRows.some((gap) => gap.test(text.trimEnd())) || itemRow?.test(text.trimEnd()) === true;
  let last = boxTop - 1;
  while (last >= 0 && skipped(texts[last]!)) last--;
  return last;
}

/** The key rows indented by two spaces over a notice's last row, top row first, and the row over them. */
interface KeyRows {
  /** The row over the indented key rows: an inline head, a head, or a row between the head and the key block. */
  readonly top: number;
  /** Each indented key row's items, top row first. */
  readonly rows: string[][];
}

/** The key rows indented by two spaces, walking up from `last`; lettered keys with `letters`. */
function keyRowsUp(texts: readonly string[], last: number, letters: boolean): KeyRows {
  const rows: string[][] = [];
  let top = last;
  for (; top >= 0; top--) {
    const text = texts[top]!.trimEnd();
    const items = CONTINUATION.test(text) ? keyItems(text, letters) : null;
    if (items === null) break;
    rows.unshift(items);
  }
  return { top, rows };
}

/** The notice whose head stands at or over `top`, the row over its key block, read under the head's
 *  rules: a lettered key block only under a `letters` head, a block of digits only under any other. */
function headedNotice(
  texts: readonly string[],
  top: number,
  notices: readonly NoticeHead[],
  block: Pick<AboveNotice, "last" | "end" | "keys">,
  letters: boolean,
  width: number,
): AboveNotice | null {
  const heads = headPatterns(notices);
  const head = headRowOver(texts, top, heads, width);
  if (head === null) return null;
  const notice = notices[heads.findIndex((pattern) => pattern.test(head.text))]!;
  if ((notice.letters === true) !== letters) return null;
  const span = readSpan(texts, head.last, top, notice.body === true);
  if (span === null) return null;
  return { ...block, first: head.first, text: [headText(head.text), ...span.continuation].join(" "), body: span.body };
}

/**
 * The notice whose key block stands over the box's top edge `boxTop`, with only blank rows and rows a
 * pattern of `gaps` matches between, or null when the rows there are not exactly a notice the profile
 * names. The heads with a `keyRow` are read only when no other head reads ({@link keyRowNotice}).
 */
export function readAboveNotice(
  texts: readonly string[],
  boxTop: number,
  notices: readonly NoticeHead[],
  gaps: readonly string[],
  gapItems: readonly NoticeGapItem[],
): AboveNotice | null {
  const { heads, keyRowHeads } = splitHeads(notices);
  return headedAbove(texts, boxTop, heads, gaps, gapItems) ?? keyRowNotice(texts, boxTop, keyRowHeads);
}

/**
 * Whether `row`, the one row between a `keyRow` head's key row and the box's top edge `edge`, is one of
 * the head's `toasts`, right-aligned as the harness draws it: led by at least {@link TOAST_MIN_LEAD}
 * spaces, ending {@link TOAST_RIGHT_MARGIN} columns short of the edge's end, its text matching a toast.
 */
function isGapToast(row: string, edge: string, toasts: readonly RegExp[]): boolean {
  if (toasts.length === 0) return false;
  const text = row.trimEnd();
  const lead = /^ */u.exec(text)![0].length;
  if (lead < TOAST_MIN_LEAD || displayWidth(edge.trimEnd()) - displayWidth(text) !== TOAST_RIGHT_MARGIN) return false;
  const toast = text.slice(lead);
  return toasts.some((pattern) => pattern.test(toast));
}

/**
 * The body rows over a `bodyKeyRow` head's key row `last`: one blank row right over it, then one to
 * {@link MAX_KEY_ROW_BODY_ROWS} rows each indented by two spaces or more and none a key row, then a
 * blank row over them. Undefined for any other shape: no blank row under them, none at all, more of
 * them, a row in their run indented by less, no blank row over them.
 */
function keyRowBody(texts: readonly string[], last: number): { readonly first: number; readonly last: number } | undefined {
  const under = last - 1;
  if (under < 0 || texts[under]!.trim().length > 0) return undefined;
  let first = under;
  for (let row = under - 1; row >= 0; row--) {
    const text = texts[row]!.trimEnd();
    if (text.length === 0) break;
    if (!BODY_ROW.test(text) || isSingleKeyRow(text) || under - row > MAX_KEY_ROW_BODY_ROWS) return undefined;
    first = row;
  }
  // The run must end on a blank row with a row over it for the head.
  if (first === under || first < 2) return undefined;
  return { first, last: under - 1 };
}

/**
 * The notice under a head the profile gives a `keyRow`, in its one shape: from the top, the head, up to
 * {@link MAX_CONTINUATION_ROWS} continuation rows, the one key row the head's `keyRow` matches, one gap
 * row, then the box's top edge `boxTop`. The gap row is blank, or one of the head's `gapToasts`
 * right-aligned to the edge ({@link isGapToast}), and then the notice is marked `gapToast`. The head is
 * the topmost row of the run of continuation rows over the key row that the head pattern matches, so a
 * title that wraps onto a row that begins like a head keeps its first row. A row of that run that reads
 * as a key row ends it. Under a head that names a `bodyKeyRow`, the key row that pattern matches stands
 * instead after a body ({@link keyRowBody}), and the head's run of rows ends over the blank row over
 * that body. Null for any other shape: any other gap row, a second gap row, a wrapped key block, a key
 * row with any other item.
 */
function keyRowNotice(texts: readonly string[], boxTop: number, heads: readonly KeyRowHead[]): AboveNotice | null {
  const last = boxTop - 2;
  if (heads.length === 0 || last < 1) return null;
  const gap = texts[boxTop - 1]!;
  const blank = gap.trim().length === 0;
  const keyLine = texts[last]!.trimEnd();
  const items = keyItems(keyLine, false);
  const keys = items === null ? null : blockKeys([items], false);
  if (keys === null) return null;
  for (const { head, keyRow, bodyKeyRow, gapToasts } of heads) {
    const plain = keyRow.test(keyLine);
    if (!plain && bodyKeyRow?.test(keyLine) !== true) continue;
    if (!blank && !isGapToast(gap, texts[boxTop]!, gapToasts)) continue;
    const body = plain ? null : keyRowBody(texts, last);
    if (body === undefined) continue;
    // The row under the head's run: the key row, or the blank row over the body.
    const under = body === null ? last : body.first - 1;
    // The whole run of rows over it, so a head-looking row past the cap ends the read rather than
    // shifting the head down onto a later row of the same title (codex collie-a99gc-r1, P2).
    let first = -1;
    for (let row = under - 1; row >= 0; row--) {
      const text = texts[row]!.trimEnd();
      if (!CONTINUATION.test(text) || isSingleKeyRow(text)) break;
      if (head.test(text)) first = row;
    }
    if (first < 0 || under - first > MAX_CONTINUATION_ROWS + 1) continue;
    const text = texts
      .slice(first, under)
      .map((row) => row.trim())
      .join(" ");
    const notice: AboveNotice = { first, last, end: boxTop - 1, text, keys, body, keyRowOnly: true };
    return blank ? notice : { ...notice, gapToast: true };
  }
  return null;
}

/** {@link readAboveNotice} under the heads with no `keyRow`. */
function headedAbove(
  texts: readonly string[],
  boxTop: number,
  notices: readonly NoticeHead[],
  gaps: readonly string[],
  gapItems: readonly NoticeGapItem[],
): AboveNotice | null {
  if (notices.length === 0) return null;
  const last = lastRowOver(texts, boxTop, gaps, gapItems);
  if (last < 1) return null;
  const end = boxTop - 1;
  // The box's top edge spans the pane, so its width is the width the harness wrapped the notice to.
  const width = displayWidth(texts[boxTop]?.trimEnd() ?? "");
  const digits = keyRowsUp(texts, last, false);
  if (digits.top < 0) return null;
  const inline = inlineHead(texts[digits.top]!.trimEnd(), notices);
  if (inline !== null) {
    const keys = blockKeys([inline.items, ...digits.rows], false);
    return keys === null ? null : { first: digits.top, last, end, text: inline.text, keys, body: null };
  }
  const digitKeys = blockKeys(digits.rows, false);
  if (digitKeys !== null) return headedNotice(texts, digits.top, notices, { last, end, keys: digitKeys }, false, width);
  // A row of lettered keys is read only for a profile that names a `letters` head, and only under one.
  if (!notices.some((notice) => notice.letters === true)) return null;
  const lettered = keyRowsUp(texts, last, true);
  const letterKeys = lettered.top < 0 ? null : blockKeys(lettered.rows, true);
  return letterKeys === null ? null : headedNotice(texts, lettered.top, notices, { last, end, keys: letterKeys }, true, width);
}
