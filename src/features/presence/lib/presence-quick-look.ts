// SPDX-License-Identifier: MIT
/**
 * Quick look on an agent: where is it, and what is it working on. The agent becomes the one
 * present agent (presence is one at a time, so any other is taken back), and the view goes to it:
 * driving a tile, to that tile, where its chat opens docked at its cursor (the cursors land it,
 * `usePresenceLanding`); not driving, to its chat tile, whose header says what it is doing now, or
 * the tile it last acted in. A quick look only ever brings the person to the agent: an agent
 * already present stays present. Closing it takes the presence back.
 */
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/tauri/commands";

import { closeCursorChat } from "./cursor-chat-open";
import { letUse, presenceControlOf, takeBack } from "./presence-control";
import {
  cancelPresenceLanding,
  goToRosterEntry,
  locateAgent,
  sessionPlaceOf,
} from "./presence-go-to";
import { usePresenceStore } from "./presence-store";

/** An agent by its role key (`roleKeyOf`) and its session (id, else handle). */
export interface QuickLookTarget {
  role: string;
  session: string;
}

/** The roles whose presence a quick look turned on: closing it takes only those back. */
const granted = new Set<string>();

/** The agents list's row for `session`, by its id or its handle. */
const rowOf = (session: string): AgentSessionRow | undefined =>
  useAgentListProjectionStore
    .getState()
    .sessions?.find((r) => r.sessionId === session || r.id === session || r.handle === session);

/** Opens a quick look on `target`'s agent. An agent the list doesn't know is left as it is. */
export function openAgentQuickLook({ role, session }: QuickLookTarget): void {
  const row = rowOf(session);
  if (!row) return;
  const current = row.sessionId ?? row.handle;
  const presence = usePresenceStore.getState().bySession[current] ?? null;
  const location = locateAgent(row, presence);
  // Already present: it stays so, and there is no change to send (each one goes to the engine).
  if (!presenceControlOf({ role }).present) {
    granted.add(role);
    void letUse({ role }).then(() => {
      if (presenceControlOf({ role }).present) return;
      // The engine refused: no cursor will be drawn to land on, so go to its chat instead.
      granted.delete(role);
      cancelPresenceLanding(current);
      goToRosterEntry({ currentSession: current, presenceOn: false, location }, sessionPlaceOf);
    });
  }
  goToRosterEntry({ currentSession: current, presenceOn: true, location }, sessionPlaceOf);
}

/** Closes the quick look on `target`'s agent: its chat closes, and the presence the quick look
 *  turned on is taken back (presence the person had given before stays). */
export function closeAgentQuickLook({ role, session }: QuickLookTarget): void {
  if (granted.delete(role)) takeBack({ role });
  closeCursorChat(rowOf(session)?.sessionId ?? session);
}

/** Forgets what quick looks turned on (a test starts clean). */
export function resetQuickLooksForTests(): void {
  granted.clear();
}
