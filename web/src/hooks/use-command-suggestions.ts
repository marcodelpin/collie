import { useEffect, useRef, useState } from "react";

import { commandsFor, isCommandDraft, suggestCommands, type AgentCommand } from "@/lib/agent-commands";
import { fetchClaudeCommands, type ClaudeCommand } from "@/lib/api";
import { askCommands, commandAnswerKey, lastCommandAnswer } from "@/lib/command-answers";
import { canonicalAgent, rowsFor } from "@/lib/operator-scope";
import type { Scope } from "@/lib/scope";
import type { OperatorCommand } from "@/lib/types";

// The commands the strip above the box offers for a typed `/` or `$` word. They come from the same list as the
// command sheet: the shipped commands and the skills and commands the pane's machine has on disk. The machine
// is asked when the word begins, once per word, so a skill installed a minute ago is there.

const NONE: readonly AgentCommand[] = [];

interface Options {
  draft: string;
  /** False where the strip is not wanted at all: a shell, a locked box, Type into terminal. */
  enabled: boolean;
  agent: string | null | undefined;
  paneId: string | undefined;
  scope: Scope | undefined;
  /** The operator's own rows; where they address the pane they replace the list, and nothing is asked. */
  mine: readonly OperatorCommand[] | undefined;
}

export function useCommandSuggestions({ draft, enabled, agent, paneId, scope, mine }: Options): readonly AgentCommand[] {
  const wanted = enabled && isCommandDraft(draft);
  const family = canonicalAgent(agent?.toLowerCase().trim() ?? "");
  const host = scope?.host ?? "";
  const session = scope?.session ?? "";
  const key = commandAnswerKey(scope, paneId, family);
  const own = wanted && rowsFor(mine ?? [], agent, (row) => row.command).length > 0;
  const asks = wanted && !own && family !== "" && paneId !== undefined;
  const [answer, setAnswer] = useState<{ key: string; rows: readonly ClaudeCommand[] } | null>(null);

  useEffect(() => {
    if (!asks || paneId === undefined) return;
    let live = true;
    const requestScope: Scope = {};
    if (host !== "") requestScope.host = host;
    if (session !== "") requestScope.session = session;
    const run = async () => {
      const rows = await askCommands(key, () => fetchClaudeCommands(paneId, requestScope));
      if (live && rows !== null) setAnswer({ key, rows });
    };
    void run();
    return () => {
      live = false;
    };
  }, [asks, key, paneId, host, session]);

  // A chip on screen keeps its place while the word stays the same: what the answer adds goes after the others.
  const drawn = useRef<{ draft: string; key: string; rows: readonly AgentCommand[] }>({ draft: "", key: "", rows: NONE });
  if (!wanted) {
    drawn.current = { draft: "", key: "", rows: NONE };
    return NONE;
  }
  const found = own ? undefined : answer?.key === key ? answer.rows : lastCommandAnswer(key);
  const rows = suggestCommands(draft, commandsFor(agent, mine, found));
  const before = drawn.current;
  if (before.draft === draft && before.key === key && before.rows.length > 0) {
    const shown = new Set(before.rows.map((c) => c.command));
    const added = rows.filter((c) => !shown.has(c.command));
    if (added.length === 0) return before.rows;
    drawn.current = { draft, key, rows: [...before.rows, ...added] };
  } else {
    drawn.current = { draft, key, rows };
  }
  return drawn.current.rows;
}
