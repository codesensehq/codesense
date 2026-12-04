// SPDX-License-Identifier: MIT
import { toast } from "sonner";

import { userFacingErrorMessage } from "@/shared/lib/error-message";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentRow } from "@/tauri/commands";

import { openAgentRunning } from "../agents-virtual-tab";
import type { AgentRowState, AgentRowStatus } from "../lib/agent-row-state";

const WORD: Record<AgentRowState, string> = {
  needs: "Needs you",
  running: "running",
  broken: "Can't launch",
  archived: "Archived",
  ready: "Ready",
};

/** What a row's state word says when it has live instances: the count, in the state's own words. */
function liveLabel(state: AgentRowState, live: number): string {
  if (state === "running") return `${live} running`;
  return `${WORD[state]} · ${live}`;
}

/**
 * Shows `row`'s live agents: the bottom agents list, filtered to it. With tiles on and the
 * bottom pane hidden the list stays put, so the pane never opens: `onShow` selects the agent's
 * definition and the Agents tab opens on its Running view. A failure there says so in a toast.
 */
export function showLiveAgents(row: AgentRow, onShow: (key: string) => void): void {
  const revealed = useViewerStore
    .getState()
    .revealAgentsListFor({ agentKey: row.key, name: row.name });
  if (revealed) return;
  onShow(row.key);
  openAgentRunning(row.key).catch((err: unknown) =>
    toast.error(`Couldn't show ${row.name}'s running agents`, {
      description: userFacingErrorMessage(err),
    }),
  );
}

/**
 * A row's state in a word. One rule, whatever the state: a row with live instances (`live > 0`)
 * shows the word as a button that shows its live agents (`showLiveAgents`), so the shortcut
 * never depends on the state; a row with none shows the plain word.
 */
export function StateWord({
  row,
  status,
  onShow,
}: {
  row: AgentRow;
  status: AgentRowStatus;
  /** Shows the agent's definition, where its live agents can't show. */
  onShow: (key: string) => void;
}) {
  if (status.live > 0) {
    return (
      <button
        type="button"
        data-testid="agent-running"
        title="Show its live agents"
        className="rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={() => showLiveAgents(row, onShow)}
      >
        {liveLabel(status.state, status.live)}
      </button>
    );
  }
  return (
    <span data-testid="agent-state">
      {WORD[status.state] === "running" ? "Ready" : WORD[status.state]}
    </span>
  );
}
