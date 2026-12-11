// SPDX-License-Identifier: MIT
/**
 * The agent popover's facts line, under its head: the story the agent is on, the workspace it
 * works in, how long since it last did anything, and the app it is using while the person lets it
 * use their apps (D51, D53). Every fact comes from what the Agents list already holds for its row,
 * so opening the popover reads nothing more. A fact the agent has none of is left out; with none
 * at all the line is not drawn.
 */
import { usePresenceControl } from "@/features/presence/lib/presence-control";
import { roleKeyOf } from "@/features/presence/lib/presence-item";
import { usePresenceStore } from "@/features/presence/lib/presence-store";
import { appIdTitle } from "@/features/viewer/lib/app-tile-title";
import { useNow } from "@/shared/hooks/use-now";
import { formatAgo } from "@/shared/lib/format-updated-ago";
import type { AgentSessionRow } from "@/tauri/commands";

/** How often the "last active" fact is read again. */
const TICK_MS = 15_000;

export function PopupFacts({
  row,
  workspace,
}: {
  row: AgentSessionRow;
  /** The workspace the agent works in, as its row names it; null for none. */
  workspace: string | null;
}): React.JSX.Element | null {
  const story = row.story || row.provenance?.storyId || null;
  const lastMs = row.activityAtMs ?? null;
  const now = useNow(lastMs !== null, TICK_MS);
  const present = usePresenceControl({ role: roleKeyOf(row) }).present;
  const app = usePresenceStore((s) =>
    present && row.sessionId ? (s.bySession[row.sessionId]?.app ?? null) : null,
  );
  if (!story && !workspace && lastMs === null && !app) return null;
  return (
    <div className="ag-popup-facts" data-testid="agent-popup-facts">
      {story && (
        <span>
          Story <b>{story}</b>
        </span>
      )}
      {workspace && (
        <span>
          Workspace <b>{workspace}</b>
        </span>
      )}
      {lastMs !== null && (
        <span>
          Last active <b>{formatAgo(lastMs, now)}</b>
        </span>
      )}
      {app && (
        <span className="ag-popup-using" data-testid="agent-popup-using">
          using {appIdTitle(app)}
        </span>
      )}
    </div>
  );
}
