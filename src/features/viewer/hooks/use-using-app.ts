// SPDX-License-Identifier: MIT
import { usePresenceControl } from "@/features/presence/lib/presence-control";
import { roleKeyOf } from "@/features/presence/lib/presence-item";
import { usePresenceStore } from "@/features/presence/lib/presence-store";
import { WORKING_STATUSES } from "@/shared/lib/agent-status-config";
import type { AgentStatus } from "@/shared/lib/agent-status-config";
import type { AgentSessionRow } from "@/tauri/commands";

import { projectedAgentStatus } from "./use-agent-status-of";

/**
 * The app an agent is using, for its "using" line (D51, D53): the app it acts in, while the person
 * lets it use their apps and it is at work. Parked, done or waiting on the person, it uses nothing.
 * The Agents list row and its popover read this one rule; `status` is the one the row shows.
 */
export function useUsingApp(
  row: AgentSessionRow,
  status: AgentStatus = projectedAgentStatus(row),
): string | null {
  const present = usePresenceControl({ role: roleKeyOf(row) }).present;
  const working = WORKING_STATUSES.includes(status);
  return usePresenceStore((s) =>
    present && working && row.sessionId ? (s.bySession[row.sessionId]?.app ?? null) : null,
  );
}
