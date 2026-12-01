// SPDX-License-Identifier: MIT
/**
 * The app's side of story workspaces: {@link openStoryWorkspace} and {@link closeAndKeep} over
 * the window store, the session list and the group files. Every caller reaches here only with
 * tiles on.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { type RetiredWorkspace, retiredWorkspaceIds } from "@/shared/hooks/retired-workspace";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { readLayout, saveLayout } from "@/shared/stores/layout-store-client";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { dashboardKillByHandle, resolveStoryPath, type SessionListRow } from "@/tauri/commands";

import { closeAndKeep, type CloseAndKeepDeps, type CloseAndKeepResult } from "./close-and-keep";
import { agentKeyOfHandle } from "./session-of-agent-key";
import { storyIdFromHandle } from "./session-story";
import { isKeyInTiles, openKeyInTiles } from "./tile-key-actions";
import {
  openStoryWorkspace,
  type StoryWorkspaceDeps,
  type StoryWorkspaceOpen,
} from "./story-workspace";

function sessions(): readonly SessionListRow[] | null {
  const store = useInboxSessionsStore.getState();
  if (store.sessions === null) void store.load();
  return store.sessions;
}

const tree = (teamKey: string) => selectForegroundTileRoot(useViewerStore.getState(), teamKey);

/** The app's dependencies for {@link openStoryWorkspace}. */
function liveStoryWorkspaceDeps(): StoryWorkspaceDeps {
  return {
    resolveTeam: async (storyId) => {
      const { team } = await resolveStoryPath(storyId);
      const org = useOrgStore.getState().activeOrgSlug;
      if (!org) throw new Error("no active org");
      return { org, team };
    },
    ensureOpen: (teamKey, storyId) =>
      useViewerStore.getState().ensureStoryWorkspaceOpen(teamKey, storyId, { focus: true }),
    tree,
    saved: async (target) => (await readLayout(target)) ?? null,
    sessions,
    commit: (teamKey, next) =>
      useViewerStore.getState().commitForegroundTileTree(teamKey, next, { gesture: "tile.open" }),
  };
}

/** The app's dependencies for {@link closeAndKeep}. */
function liveCloseAndKeepDeps(): CloseAndKeepDeps {
  return {
    tree,
    commit: (teamKey, next) =>
      useViewerStore
        .getState()
        .commitForegroundTileTree(teamKey, next, { gesture: "tile.closeKey" }),
    saveArrangement: (target, arrangement) =>
      saveLayout(target, arrangement, { gesture: "tile.closeKey" }),
    closeWorkspace: (teamKey, workspaceId, { killTerminals }) =>
      useViewerStore.getState().closeWorkspace(teamKey, workspaceId, { killTerminals }),
    sessions,
    endSession: (handle) => dashboardKillByHandle(handle),
  };
}

/** Opens story `storyId`'s workspace in the app. */
export function openStoryWorkspaceInApp(storyId: string): Promise<StoryWorkspaceOpen | null> {
  return openStoryWorkspace(storyId, liveStoryWorkspaceDeps());
}

/** `workspace.closeAndKeep` in the app, for the workspace `workspaceId` of `teamKey`. */
export function closeAndKeepInApp(
  teamKey: string,
  workspaceId: string,
  storyId: string,
  opts: { merged?: boolean; endBusy?: boolean } = {},
): Promise<CloseAndKeepResult> {
  return closeAndKeep(teamKey, workspaceId, storyId, liveCloseAndKeepDeps(), opts);
}

/**
 * `close_workspace {keepSessions:true}` in the app: the retired rows close and keep their
 * sessions. With tiles on a story workspace closes and keeps its arrangement; any other row, or
 * any row with tiles off, closes as today's minimized shadow that keeps its terminals.
 */
export async function keepWorkspaceClosedInApp(retired: RetiredWorkspace): Promise<void> {
  const store = useViewerStore.getState();
  const { open } = retiredWorkspaceIds(store, retired);
  const tiles = open.length > 0 && (await tilesEnabled());
  for (const id of open) {
    const ws = store.workspaces[retired.teamKey]?.find((w) => w.id === id);
    if (tiles && ws?.kind === "story" && ws.storyId) {
      await closeAndKeepInApp(retired.teamKey, id, ws.storyId);
    } else {
      useViewerStore.getState().closeWorkspace(retired.teamKey, id, { killTerminals: false });
    }
  }
  if (open.length > 0) useViewerStore.getState().persistState();
}

/**
 * Go to ‹sender› with tiles on: a sender working on a story whose tile is not on screen opens its
 * story workspace with its tile focused; one on screen is focused where it is. False for a sender
 * with no story or no agent tile, or with tiles off, so today's target runs.
 */
export async function goToSenderInStoryWorkspace(handle: string): Promise<boolean> {
  if (!(await tilesEnabled())) return false;
  const key = agentKeyOfHandle(handle);
  const row = sessions()?.find((r) => r.handle === handle);
  const storyId = row?.story ?? storyIdFromHandle(handle);
  if (!key || !storyId) return false;
  const active = getActiveTeamKey();
  if (active && isKeyInTiles(active, key)) return openKeyInTiles(active, key);
  const opened = await openStoryWorkspaceInApp(storyId);
  if (!opened) return false;
  // Shown and focused where the arrangement put it, else opened as a tab.
  openKeyInTiles(opened.teamKey, key);
  return true;
}
