import { useEffect, useMemo, useState } from "react";

import { commandsFor, isCommandDraft, suggestCommands, type AgentCommand } from "@/lib/agent-commands";
import { fetchClaudeCommands } from "@/lib/api";
import { askCommands, commandAnswerKey, lastCommandAnswer } from "@/lib/command-answers";
import { canonicalAgent, rowsFor } from "@/lib/operator-scope";
import type { Scope } from "@/lib/scope";
import type { OperatorCommand } from "@/lib/types";

// The commands the strip above the box offers for a typed `/` or `$` word. They come from the same list as the
// command sheet: the shipped commands and the skills and commands the pane's machine has on disk. The machine
// is asked when the word begins, once per word, so a skill installed a minute ago is there. The chips follow the
// newest list at once, best match first: a tap on one fills the box and sends nothing.

const NONE: readonly AgentCommand[] = [];

interface Options {
  draft: string;
  /** False where the strip is not wanted at all: a shell, a locked box, Type into terminal. */
  enabled: boolean;
  agent: string | null | undefined;
  paneId: string | undefined;
  /** Which process and folder the pane holds: a list belongs to both. */
  instance: string | undefined;
  cwd: string | undefined;
  scope: Scope | undefined;
  /** The operator's own rows; where they address the pane they replace the list, and nothing is asked. */
  mine: readonly OperatorCommand[] | undefined;
}

export interface CommandSuggestions {
  commands: readonly AgentCommand[];
  /** The first list of this pane is on its way: the row keeps its place until it is here, matches or none. */
  holdOpen: boolean;
}

export function useCommandSuggestions({ draft, enabled, agent, paneId, instance, cwd, scope, mine }: Options): CommandSuggestions {
  const sigil = enabled && isCommandDraft(draft) ? draft.charAt(0) : "";
  const family = canonicalAgent(agent?.toLowerCase().trim() ?? "");
  const host = scope?.host ?? "";
  const session = scope?.session ?? "";
  const key = commandAnswerKey({ scope, paneId, instance, cwd, family });
  const own = sigil !== "" && rowsFor(mine ?? [], agent, (row) => row.command).length > 0;
  const word = own || family === "" || paneId === undefined ? "" : sigil;
  // The answers live in lib/command-answers.ts; this only says which read of which pane has ended.
  const [settled, setSettled] = useState("");

  useEffect(() => {
    if (word === "" || paneId === undefined) return;
    let live = true;
    const requestScope: Scope = {};
    if (host !== "") requestScope.host = host;
    if (session !== "") requestScope.session = session;
    setSettled("");
    const run = async () => {
      await askCommands(key, () => fetchClaudeCommands(paneId, requestScope));
      if (live) setSettled(key);
    };
    void run();
    return () => {
      live = false;
    };
  }, [word, key, paneId, host, session]);

  const found = word === "" ? undefined : lastCommandAnswer(key);
  const commands = useMemo(
    () => (sigil === "" ? NONE : suggestCommands(draft, commandsFor(agent, mine, found))),
    [sigil, draft, agent, mine, found],
  );
  return { commands, holdOpen: word !== "" && found === undefined && settled !== key };
}
