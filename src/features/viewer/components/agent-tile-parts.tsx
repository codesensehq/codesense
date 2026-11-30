// SPDX-License-Identifier: MIT
/**
 * An agent tab's parts in its tile's tab bar: the icon-only Chat | CLI switch in the controls
 * slot, and its ⋯ rows after the tab's own (Summary, Editor, Diff, Agent page, then Stop… after a
 * separator). Stop… asks first, through the agents list's confirmation; the dialog lives in
 * `AgentTileStopHost`, mounted once beside the tiles, since a menu's items unmount as it closes.
 * A failed agent's ⋯ has no Stop…: it reads Close tile. An agent on an offline machine keeps
 * Stop… dimmed with the reason.
 */
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { openAgentFullView, teamAgentPage } from "@/features/inbox/lib/agent-full-view";
import { useDetectedEditors } from "@/shared/hooks/use-detected-editors";
import { getErrorMessage } from "@/shared/lib/error-message";
import { logger } from "@/shared/lib/logger";
import { openInEditorFromCwd } from "@/shared/lib/open-in-editor";
import { basename } from "@/shared/lib/path";
import { isRemoteWorkspace } from "@/shared/lib/workspace-location";
import { useOrgStore } from "@/shared/stores/org-store";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  selectRunningTerminalTabIndex,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { openTab } from "@/shared/tiling/tile-tabs";
import type { AgentSessionRow } from "@/tauri/commands";

import { useEditorChoice } from "../lib/cli-workspace/store/terminal-selectors";
import { editorLaunchLabel } from "../lib/editor-launch-label";
import { sessionOfAgentKey } from "../lib/session-of-agent-key";
import { confirmEnd } from "../lib/terminal-close";
import { closeTileTab } from "../lib/tile-terminal-close";
import { chooseAgentTileView, useAgentTileView } from "../stores/agent-tile-view";
import { useAgentStop } from "./agent-stop-dialog";
import { openAgentResult } from "./agent-result-panel";
import { useAgentRowOfKey } from "./agent-tile-body";
import { SessionChatCliSwitch } from "./session-chat-cli-switch";

/** Today's offline reason, as a strip tab's ⋯ gives it. */
export const OFFLINE_STOP_REASON =
  "This machine is offline: the agent can be stopped once it reconnects.";

/** The agent tile's switch: icon only, its tile's view, and the person's choice kept by tile. */
export function AgentTileSwitch({ tileKey }: { tileKey: string }) {
  const rows = useInboxSessionsStore((s) => s.sessions);
  const found = sessionOfAgentKey(tileKey, rows);
  const sessionId = found.state === "running" ? found.sessionId : "";
  const view = useAgentTileView(tileKey, sessionId);
  if (!sessionId) return null;
  return (
    <SessionChatCliSwitch
      tabId={sessionId}
      sessionId={sessionId}
      mode={view}
      iconOnly
      onChange={(next, how) =>
        chooseAgentTileView(tileKey, sessionId, next, how === "keyboard" ? "focus" : "keep")
      }
    />
  );
}

/** The workspace the session `sessionId` runs in, and whether its machine is offline. */
function useAgentHome(sessionId: string): { ws: Workspace | null; offline: boolean } {
  return useViewerStore(
    useShallow((s) => {
      if (sessionId)
        for (const [teamKey, byWorkspace] of Object.entries(selectRunningTerminalTabIndex(s)))
          for (const [wsId, tabs] of Object.entries(byWorkspace)) {
            const tab = tabs.find((t) => t.sessionId === sessionId || t.id === sessionId);
            if (tab)
              return {
                ws: s.workspaces[teamKey]?.find((w) => w.id === wsId) ?? null,
                offline: tab.origin?.offlineSince !== undefined,
              };
          }
      return { ws: null, offline: false };
    }),
  );
}

/** The diff key of a story workspace's worktree: a machine's by its id, a local one by its
 *  folder name; null for any other workspace. */
export function diffKeyOfWorkspace(ws: Workspace | null): string | null {
  if (!ws || ws.kind !== "story") return null;
  if (isRemoteWorkspace(ws)) return `diff:source:${ws.id}`;
  return ws.cwd ? `diff:source:${basename(ws.cwd)}` : null;
}

let requestTileStop: ((row: AgentSessionRow) => void) | null = null;

/** The agent tiles' Stop… confirmation, mounted once beside the tiles. */
export function AgentTileStopHost() {
  const { requestStop, dialog } = useAgentStop();
  useEffect(() => {
    requestTileStop = (row) => requestStop(row);
    return () => {
      requestTileStop = null;
    };
  }, [requestStop]);
  return dialog;
}

/** The agent's ⋯ rows, after the tab's own. `teamKey` is the team whose tiles hold the tab. */
export function AgentTileMenu({ tileKey, teamKey }: { tileKey: string; teamKey: string }) {
  const ref = tileRefOfKey(tileKey);
  const rows = useInboxSessionsStore((s) => s.sessions);
  const found = sessionOfAgentKey(tileKey, rows);
  const row = useAgentRowOfKey(tileKey);
  const sessionId = found.state === "running" ? found.sessionId : "";
  const { ws, offline } = useAgentHome(sessionId);
  const editor = useEditorChoice();
  const editorSet = editor.id !== "" && (editor.id !== "custom" || editor.customCmd.trim() !== "");
  const detectedEditors = useDetectedEditors(editorSet && editor.id !== "custom");
  const page = useOrgStore((s) =>
    ref?.kind === "agent" ? teamAgentPage(s.orgs, ref.org, ref.team) : null,
  );
  if (ref?.kind !== "agent") return null;

  const failed = found.state === "exited" || (row !== undefined && !row.alive);
  const runId = row?.provenance?.runId || row?.outputRunId || null;
  const diffKey = diffKeyOfWorkspace(ws);
  const cellOfTab = () =>
    cellHoldingTab(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), tileKey);

  return (
    <>
      {runId && (
        <DropdownMenuItem
          onSelect={() =>
            openAgentResult({
              run_id: runId,
              sessionId: row?.alive ? row.sessionId : null,
              story_id: row?.provenance?.storyId || null,
            })
          }
        >
          Summary
        </DropdownMenuItem>
      )}
      {editorSet && ws?.cwd && ws.status === "ready" && (
        <DropdownMenuItem onSelect={() => void openInEditorFromCwd(ws.cwd)}>
          {editorLaunchLabel(editor.id, editor.customCmd, detectedEditors)}
        </DropdownMenuItem>
      )}
      {diffKey && (
        <DropdownMenuItem
          onSelect={() => {
            const cell = cellOfTab();
            if (cell) useTileCellTabs.getState().update(teamKey, (c) => openTab(c, cell, diffKey));
          }}
        >
          Diff
        </DropdownMenuItem>
      )}
      {page && found.state !== "unknown" && (
        <DropdownMenuItem
          onSelect={() =>
            openAgentFullView({ org: ref.org, team: ref.team, handle: found.handle, page })
          }
        >
          Agent page
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {failed ? (
        <DropdownMenuItem
          onSelect={() => {
            const cell = cellOfTab();
            if (!cell) return;
            closeTileTab(teamKey, cell, tileKey, { ask: confirmEnd }).catch((e) =>
              logger.warn("tiles", `closing an agent tile failed: ${getErrorMessage(e)}`),
            );
          }}
        >
          Close tile
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          disabled={offline || !row}
          title={offline ? OFFLINE_STOP_REASON : undefined}
          onSelect={() => {
            if (row) requestTileStop?.(row);
          }}
        >
          <span className="flex flex-col">
            <span>Stop…</span>
            {offline && (
              <span className="text-xs text-muted-foreground">{OFFLINE_STOP_REASON}</span>
            )}
          </span>
        </DropdownMenuItem>
      )}
    </>
  );
}
