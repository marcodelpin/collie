import { Badge } from "@/components/ui/badge";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";
import type { AgentView } from "@/lib/types";
import { cn } from "@/lib/utils";

// THE SESSION RUNS AN OLDER AGENT THAN THE ONE INSTALLED (`AgentView.agentUpdate`, bridge/agent-update.ts), said in
// words: a person restarts the session when it suits them. It is information, so it is text and no control: nothing
// here takes a tap, moves a row or types into the pane. Both draw nothing without the fact. The ink is the caution
// ink of the no-prompts badge.

type Pane = Pick<AgentView, "agentUpdate">;

/** The word on a row. 16px like the pane's own badge (pane-badge.tsx), so the name's line keeps its height. */
export function AgentUpdateBadge({ pane, className }: { pane: Pane; className?: string }) {
  useLocale();
  if (pane.agentUpdate === undefined) return null;
  return (
    <Badge
      variant="outline"
      data-slot="agent-update-badge"
      className={cn("h-4 border-status-working px-1 py-0 text-[11px] leading-none text-status-working", className)}
    >
      {t("agentUpdate.badge")}
    </Badge>
  );
}

/** The pane header's words, in its 12px second line: the version a restart brings, and both versions for a screen reader. */
export function AgentUpdateNote({ pane, className }: { pane: Pane; className?: string }) {
  useLocale();
  if (pane.agentUpdate === undefined) return null;
  const { running, installed } = pane.agentUpdate;
  return (
    <span data-slot="agent-update-note" className={cn("min-w-0 truncate font-medium text-status-working", className, "leading-3")}>
      {t("agentUpdate.note", { installed })}
      <span className="sr-only">. {t("agentUpdate.detail", { running, installed })}</span>
    </span>
  );
}
