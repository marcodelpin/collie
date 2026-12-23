// Agent restart section of the design reference: a session that runs an older agent than the one installed on its
// machine. A word on the row, and the version a restart brings in the pane's header. Every card mounts the real
// components with real fixtures; the pane card is the real pane view. FINAL STATES only.

import { AgentCard } from "@/components/agent-card";
import { ListGroup } from "@/components/ui/list-group";
import { paneRowKey } from "@/lib/hosts";
import type { AgentView } from "@/lib/types";
import { herd, homeSolo, paneWorking, type PaneFixture } from "../fixtures";
import { PackedRootRouter, PaneRouter } from "../harness";
import { Card, Group, Section, type SectionDef } from "../layout";
import { PhoneFrameCard } from "./shared";

export const DEF: SectionDef = {
  id: "agent-restart",
  title: "Agent restart",
  intent:
    "A session runs an older agent than the one installed on its machine. The row says Restart, and the pane's header names the version a restart brings.",
};

const agentUpdate = { running: "2.1.355", installed: "2.1.357" } as const;
const base: AgentView = herd.find((pane) => pane.status === "working") ?? herd[0]!;

/** The marked row under the same row with no mark: the two are the same height. */
function Rows({ density }: { density: "card" | "row" }) {
  const plain: AgentView = { ...base, paneId: `${base.paneId}-${density}-current`, sessionName: "Up to date" };
  const older: AgentView = { ...base, agentUpdate, paneId: `${base.paneId}-${density}-older`, sessionName: "Refactor the parser" };
  const rows = [plain, older].map((pane) => (
    <AgentCard key={paneRowKey(pane)} agent={pane} onClick={() => {}} statusStyle={density === "row" ? "dot" : "badge"} density={density} />
  ));
  return (
    <PackedRootRouter data={homeSolo}>
      <PhoneFrameCard height={density === "row" ? 150 : 200}>
        <div className="px-4 py-4">{density === "row" ? <ListGroup>{rows}</ListGroup> : <div className="space-y-2">{rows}</div>}</div>
      </PhoneFrameCard>
    </PackedRootRouter>
  );
}

const olderPane: PaneFixture = {
  ...paneWorking,
  pane: { ...paneWorking.pane, paneId: `${paneWorking.pane.paneId}-older`, agentUpdate },
};

export function AgentRestartSection() {
  return (
    <Section def={DEF}>
      <Group title="The list">
        <Card state="agent-restart-row" label="1 row, dot status">
          <Rows density="row" />
        </Card>
        <Card state="agent-restart-card" label="2 card, status in words">
          <Rows density="card" />
        </Card>
      </Group>
      <Group title="The pane view">
        <Card state="agent-restart-header" label="3 header" span={2}>
          <PhoneFrameCard height={760}>
            <PaneRouter home={homeSolo} fixture={olderPane} />
          </PhoneFrameCard>
        </Card>
      </Group>
    </Section>
  );
}
