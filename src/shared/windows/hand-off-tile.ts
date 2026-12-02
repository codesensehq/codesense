// SPDX-License-Identifier: MIT
/**
 * A tile body's side of a move (`hand-off.ts`). The source flushes the frames the body hosts
 * (`framesOf`), then lets the body go: its host unmounts it here until the owner map names the
 * target, which mounts it after commit, so a frame loads once there. An abort mounts it here
 * again.
 *
 * A terminal tile's PTY never moves. A terminal still attaching, or a file tile with an unsaved
 * edit, acks `dirty` and stays. On commit the source tells the session server to forget its view
 * (`terminal_detach_view`); the target attaches as its own viewer and replays the snapshot. A
 * body this window never mounted acks at once with nothing to flush. A claim finds a body on
 * screen here `visible` and lets nothing go.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { runningSessionOfAgentKey } from "@/features/viewer/lib/session-of-agent-key";
import { logger } from "@/shared/lib/logger";
import { terminalManager } from "@/shared/terminal/terminal-manager";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { terminalDetachView } from "@/tauri/commands";

import { isItemDirty, type HandOffSide } from "./hand-off";
import {
  releaseTileBody,
  restoreTileBody,
  tileBodyMounted,
  tileBodyVisible,
  tileFrames,
} from "./tile-body-owner";
import { tabItemOfTile } from "./tile-tab-item";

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

/** The body cannot go yet: a file tile's unsaved edit, or a terminal still attaching. */
function tileBusy(tile: string): boolean {
  const tab = tabItemOfTile(tile);
  if (tab !== null && isItemDirty(tab)) return true;
  const session = terminalSessionOfTile(tile);
  return session !== null && terminalManager.attaching(session);
}

export function tileHandOffSide(): HandOffSide<void> {
  return {
    before(key, origin) {
      if (origin === "claim" && tileBodyVisible(key.id)) return "visible";
      if (tileBusy(key.id)) return "dirty";
      return tileBodyMounted(key.id) ? null : "now";
    },
    framesOf(key) {
      const frames = new Set(tileFrames(key.id));
      return (f) => f.element !== undefined && frames.has(f.element);
    },
    letGo(key) {
      // An edit or an attach begun during the flush keeps the body here.
      if (tileBusy(key.id)) return "dirty";
      releaseTileBody(key.id);
      return true;
    },
    takeBack(key) {
      restoreTileBody(key.id);
    },
    committed(key) {
      const session = terminalSessionOfTile(key.id);
      if (session === null) return;
      terminalDetachView(session).catch((e) =>
        logger.warn("windows", `view of ${session} not detached: ${String(e)}`),
      );
    },
  };
}
