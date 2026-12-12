// SPDX-License-Identifier: MIT
/**
 * Quick look on an agent: where is it, and what is it working on. The agent becomes the one
 * present agent (presence is one at a time, so any other is taken back), and the view goes to it:
 * driving a tile, to that tile, where its chat opens docked at its cursor (the cursors land it,
 * `usePresenceLanding`); not driving, to its chat tile, whose header says what it is doing now, or
 * the tile it last acted in. A quick look only ever brings the person to the agent: an agent
 * already present stays present. Closing it takes the presence back.
 */
import { projectedSession } from "@/features/viewer/lib/agent-list-projection";

import { closeCursorChat } from "./cursor-chat-open";
import { letUse, presenceControlOf, takeBack } from "./presence-control";
import { goToRosterEntry, locateAgent, sessionPlaceOf } from "./presence-go-to";
import { usePresenceStore } from "./presence-store";

/** An agent by its role key (`roleKeyOf`) and its session (id, else handle). */
export interface QuickLookTarget {
  role: string;
  session: string;
}

/** Opens a quick look on `target`'s agent. */
export function openAgentQuickLook({ role, session }: QuickLookTarget): void {
  if (!presenceControlOf({ role }).present) letUse({ role });
  const row = projectedSession(session);
  if (!row) return;
  const presence = usePresenceStore.getState().bySession[session] ?? null;
  goToRosterEntry(
    { currentSession: session, presenceOn: true, location: locateAgent(row, presence) },
    sessionPlaceOf,
  );
}

/** Closes the quick look on `target`'s agent: its presence is taken back, its chat closed. */
export function closeAgentQuickLook({ role, session }: QuickLookTarget): void {
  takeBack({ role });
  closeCursorChat(session);
}
