import { useEffect, useRef, useState, type MouseEvent } from "react";

import { cn } from "@/lib/utils";
import { SearchField } from "@/components/ui/search-field";
import { BottomSheet } from "@/components/ui/sheet";
import { AgentIcon } from "@/components/agent-icon";
import { usePendingConfirm } from "@/hooks/use-pending-confirm";
import { commandsFor, firstScreen, type AgentCommand } from "@/lib/agent-commands";
import { fetchClaudeCommands } from "@/lib/api";
import { askCommands, commandAnswerKey, lastCommandAnswer } from "@/lib/command-answers";
import { canonicalAgent, rowsFor } from "@/lib/operator-scope";
import type { Scope } from "@/lib/scope";
import type { OperatorCommand } from "@/lib/types";
import { t } from "@/lib/i18n";
import { useLocale } from "@/hooks/use-locale";
import { Icon } from "@/components/icons/icon";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  agent: string | undefined | null;
  /** The pane the palette types into; its machine is asked which skills Claude Code would load there. */
  paneId?: string;
  /** Which process and folder the pane holds: the kept answer belongs to both. */
  instance?: string | undefined;
  cwd?: string | undefined;
  scope?: Scope;
  /** The operator's own rows (`commands.toml`); they replace the catalog on panes they address. */
  mine?: readonly OperatorCommand[];
  /** Insert "/cmd " into the composer for the user to complete (arg-taking commands). */
  onInsert: (text: string) => void;
  /** Send "/cmd" immediately and submit (no-arg commands). */
  onSubmit: (text: string) => void;
}

/**
 * How long an opening waits for the pane's list before it draws the shipped commands alone. The rows are
 * not there yet, so nothing moves: after this the answer goes below them.
 */
export const HOLD_MS = 600;

/** The rows of one opening's first screen. Once drawn, a row keeps its place until the sheet closes. */
interface Opening {
  used: readonly AgentCommand[];
  common: readonly AgentCommand[];
  /** Every other command, in order of name: what a person has not found above is on this screen too. */
  rest: readonly AgentCommand[];
  /** The used commands of an answer that came after the drawing: below the rest, on top at the next opening. */
  late: readonly AgentCommand[];
  /** The other commands of that answer, below those. */
  lateRest: readonly AgentCommand[];
  /** The number in the heading over the common rows; it stays too, a longer one could wrap the line. */
  count: number;
}

function openingOf(all: readonly AgentCommand[]): Opening {
  const first = firstScreen(all);
  return { ...first, rest: othersOf(all, [...first.used, ...first.common]), late: [], lateRest: [], count: all.length };
}

/** The rows of `all` that are not in `shown`, in order of name. */
function othersOf(all: readonly AgentCommand[], shown: readonly AgentCommand[]): readonly AgentCommand[] {
  const names = new Set(shown.map((c) => c.command));
  return all.filter((c) => !names.has(c.command)).toSorted((a, b) => a.command.localeCompare(b.command));
}

function withLate(opening: Opening, all: readonly AgentCommand[]): Opening {
  const drawn = [...opening.used, ...opening.common, ...opening.rest];
  const shown = new Set(drawn.map((c) => c.command));
  const late = firstScreen(all).used.filter((c) => !shown.has(c.command));
  return { ...opening, late, lateRest: othersOf(all, [...drawn, ...late]) };
}

/** The commands whose name holds the words come before the ones that only speak of them. */
function matching(all: readonly AgentCommand[], q: string): readonly AgentCommand[] {
  const named = all.filter((c) => c.command.toLowerCase().includes(q));
  const told = all.filter((c) => !c.command.toLowerCase().includes(q) && c.description.toLowerCase().includes(q));
  return [...named, ...told];
}

/** The rows a search already shows stay where they are; what a newer list adds goes below them. */
function withNewHits(hits: readonly AgentCommand[], all: readonly AgentCommand[], q: string): readonly AgentCommand[] {
  const shown = new Set(hits.map((c) => c.command));
  return [...hits, ...matching(all, q).filter((c) => !shown.has(c.command))];
}

const NO_ROWS: readonly AgentCommand[] = [];
const SKELETON_WIDTHS = ["38%", "52%", "30%", "46%", "34%", "56%", "42%", "36%"] as const;

/** Stands in the rows' place while an opening waits. No button in it: there is nothing to tap yet. */
function RowsSkeleton() {
  return (
    <div aria-hidden data-slot="commands-skeleton">
      <span className="count-skeleton mb-3 block h-2.5 w-24 rounded-sm bg-muted" />
      <div className="flex flex-col gap-1">
        {SKELETON_WIDTHS.map((width) => (
          <div key={width} className="flex h-14 flex-col justify-center gap-2 px-3">
            <span className="count-skeleton h-3 rounded-sm bg-muted" style={{ width }} />
            <span className="count-skeleton h-2.5 w-3/4 rounded-sm bg-muted" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function CommandPalette({ open, onClose, ...pane }: CommandPaletteProps) {
  useLocale();
  const { agent, paneId, instance, cwd, scope, mine } = pane;
  const family = canonicalAgent(agent?.toLowerCase().trim() ?? "");
  const key = commandAnswerKey({ scope, paneId, instance, cwd, family });
  // The search a person types stays through an update of the pane's folder, so only the pane itself is counted here.
  const body = commandAnswerKey({ scope, paneId, instance: undefined, cwd: undefined, family });
  // A pane with no agent (a plain shell) has nothing to load, and the operator's own rows replace the list
  // (ADR 0018). Every other pane asks; the bridge answers an empty list for an agent it has no loader for.
  const asks = family !== "" && paneId !== undefined && rowsFor(mine ?? [], agent, (row) => row.command).length === 0;
  // Held until the sheet closes: the operator's rows can land while it is up, and the sheet must not shrink then.
  const tall = useRef(false);
  tall.current = open && (tall.current || asks);

  return (
    // A list that can grow has a sheet of one height from the start. The sheet stands on the bottom edge, so
    // rows added below would push the ones above them up.
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t("commands.title")}
      className={cn("max-h-[85dvh]", tall.current && "h-[85dvh]")}
    >
      {/* The sheet mounts its content per opening, and the key per pane: a search or an armed confirm never
          carries over, also between two machines that use the same pane id. */}
      <PaletteBody key={body} answerKey={key} asks={asks} tall={tall.current} family={family} onClose={onClose} {...pane} />
    </BottomSheet>
  );
}

interface PaletteBodyProps extends Omit<CommandPaletteProps, "open"> {
  answerKey: string;
  asks: boolean;
  tall: boolean;
  family: string;
}

function PaletteBody({ answerKey, asks, tall, family, onClose, agent, paneId, scope, mine, onInsert, onSubmit }: PaletteBodyProps) {
  // The operator's rows can land while the sheet waits for the pane; the drawing takes the ones of that moment.
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const [known] = useState(() => (asks ? lastCommandAnswer(answerKey) : undefined));
  const [found, setFound] = useState(known);
  const [newest, setNewest] = useState(() => commandsFor(agent, mine, known));
  // Only Claude Code counts what a person uses, so only its answer can change the first screen: no other
  // agent's pane waits. Null while it does.
  const [opening, setOpening] = useState<Opening | null>(() =>
    asks && known === undefined && family === "claude" ? null : openingOf(newest),
  );
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState(NO_ROWS);
  const { pending, confirm, reset } = usePendingConfirm();
  const q = query.trim().toLowerCase();
  const qRef = useRef(q);
  qRef.current = q;
  // Whether rows are on screen: a hit nobody has seen yet has no place to keep.
  const drawnRef = useRef(false);
  drawnRef.current = opening !== null;

  const host = scope?.host ?? "";
  const session = scope?.session ?? "";
  // Asked on every opening, because a skill installed a minute ago should be there. What it changes is the
  // search and the next opening; a row on screen stays under the finger that aims at it (DESIGN.md, section 2).
  useEffect(() => {
    if (!asks || paneId === undefined) {
      // The operator's rows landed during the wait: nothing is asked any more, so draw now.
      const own = commandsFor(agent, mineRef.current);
      setNewest(own);
      setOpening((cur) => cur ?? openingOf(own));
      return;
    }
    let live = true;
    const hold = setTimeout(() => {
      setOpening((cur) => cur ?? openingOf(commandsFor(agent, mineRef.current)));
    }, HOLD_MS);
    const requestScope: Scope = {};
    if (host !== "") requestScope.host = host;
    if (session !== "") requestScope.session = session;
    const run = async () => {
      const rows = await askCommands(answerKey, () => fetchClaudeCommands(paneId, requestScope));
      if (!live) return;
      clearTimeout(hold);
      setFound(rows ?? []);
      const all = commandsFor(agent, mineRef.current, rows ?? []);
      setNewest(all);
      const words = qRef.current;
      const seen = drawnRef.current;
      if (words !== "") setHits((cur) => (seen ? withNewHits(cur, all, words) : matching(all, words)));
      setOpening((cur) => {
        if (cur === null) return openingOf(all);
        return known === undefined ? withLate(cur, all) : cur;
      });
    };
    void run();
    return () => {
      live = false;
      clearTimeout(hold);
    };
  }, [asks, answerKey, agent, paneId, host, session, known]);

  function search(value: string) {
    setQuery(value);
    const next = value.trim().toLowerCase();
    setHits(next === "" ? NO_ROWS : matching(newest, next));
  }

  // A finger that came down while the rows were not there aimed at none of them, so its click, which lands
  // on whatever is drawn by then, does nothing. A key press (`detail` 0) has no finger.
  const downOnNothing = useRef(false);
  function dropBlindTap(e: MouseEvent) {
    if (e.detail !== 0 && downOnNothing.current) e.stopPropagation();
    downOnNothing.current = false;
  }

  function pick(drawn: AgentCommand) {
    // The drawn row stays as it was; what the tap does comes from the row that applies now: the operator's own
    // confirm mark or argument may have come since (collie-07p, collie-5i5).
    const c = commandsFor(agent, mine, found).find((own) => own.command === drawn.command) ?? drawn;
    if (c.takesArg) {
      onInsert(`${c.command} `);
      onClose();
      return;
    }
    if (c.dangerous && !confirm(c.command)) return; // first tap arms the confirm
    reset();
    onSubmit(c.command);
    onClose();
  }

  function row(c: AgentCommand) {
    const isPending = pending === c.command;
    return (
      <button
        key={c.command}
        type="button"
        onClick={() => pick(c)}
        className={cn(
          "flex items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors active:scale-[0.99]",
          isPending ? "bg-destructive/10" : "hover:bg-accent",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "font-mono text-sm font-semibold",
                c.dangerous ? "text-destructive" : "text-foreground",
              )}
            >
              {c.command}
            </span>
            {c.takesArg && (
              <span className="font-mono text-[11px] text-muted-foreground">{c.argHint}</span>
            )}
          </div>
          <p className="truncate text-xs text-muted-foreground">{c.description}</p>
        </div>
        {isPending ? (
          <span className="shrink-0 text-xs font-medium text-destructive">{t("commands.confirm")}</span>
        ) : c.takesArg ? (
          <Icon name="command-takes-arg" className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <Icon name="run-command" className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>
    );
  }

  function section(heading: string, rows: readonly AgentCommand[]) {
    return (
      <>
        <p className="mb-2 text-[11px] label-caps text-muted-foreground">{heading}</p>
        <div className="mb-3 flex flex-col gap-1">{rows.map(row)}</div>
      </>
    );
  }

  function content() {
    if (opening === null) return <RowsSkeleton />;
    const { used, common, rest, late, lateRest, count } = opening;
    const none = q ? hits.length === 0 : used.length + common.length + rest.length + late.length + lateRest.length === 0;
    return (
      <>
        {!q && used.length > 0 && section(t("commands.used.heading"), used)}
        {!q && section(t("commands.common.hint", { count }), common)}
        {!q && rest.length > 0 && section(t("commands.all.heading"), rest)}
        {!q && late.length > 0 && section(t("commands.used.heading"), late)}
        {!q && lateRest.length > 0 && section(t("commands.all.heading"), lateRest)}
        {q && <div className="flex flex-col gap-1">{hits.map(row)}</div>}
        {none && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t("commands.empty", { query })}
          </p>
        )}
      </>
    );
  }

  return (
    // `--sheet-body-room` is set on a wide window's dialog alone: it stands in the middle, so it keeps one
    // height the same way (see the sheet's `h-[85dvh]` above).
    <div className={cn(tall && "min-h-(--sheet-body-room)")}>
      {agent && (
        <div className="mb-3 flex items-center gap-2">
          <AgentIcon agent={agent} className="size-6" />
          <span className="text-sm font-medium">{agent}</span>
        </div>
      )}
      <SearchField
        className="mb-3"
        value={query}
        onChange={search}
        placeholder={t("commands.search.placeholder", { count: newest.length })}
      />
      <div
        aria-busy={opening === null}
        onPointerDownCapture={() => {
          downOnNothing.current = opening === null;
        }}
        onClickCapture={dropBlindTap}
      >
        {content()}
      </div>
    </div>
  );
}
