// SPDX-License-Identifier: MIT
/** The live session behind a terminal tile, which never moves with the tile's body. */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { runningSessionOfAgentKey } from "@/features/viewer/lib/session-of-agent-key";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

/** The live session a terminal tile shows: a shell tile's key is its session, an agent tile's
 *  is its agent's running one. Null for any other tile, or an agent with none. */
export function terminalSessionOfTile(tile: string): string | null {
  switch (tileKindOf(tile)) {
    case "shell":
      return tile;
    case "agent":
      return runningSessionOfAgentKey(tile, useInboxSessionsStore.getState().sessions);
    default:
      return null;
  }
}
