// SPDX-License-Identifier: MIT
/**
 * An agent tab's parts in its tile's tab bar: the icon-only Chat | CLI switch in the controls
 * slot, and its ⋯ rows after the tab's own (Interrupt while a turn runs, Summary, Editor, Diff,
 * Agent page, then Stop… after a separator). Stop… asks first, through the agents list's
 * confirmation; the dialog lives in `AgentTileStopHost`, mounted once beside the tiles, since a
 * menu's items unmount as it closes. A failed agent's ⋯ has no Stop…: it reads Close tile, for an
 * agent the tile shows crashed as well as one that has ended. An agent on an offline machine keeps
 * Stop… dimmed with the reason. The Foreman's tile has no Stop…: it is stopped from its page.
 */
import { Check } from "lucide-react";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { isForemanAgent } from "@/features/foreman/open-foreman";
import { closeFailureToast } from "@/features/shell/lib/close-failure-toast";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { openAgentFullView, teamAgentPage } from "@/features/inbox/lib/agent-full-view";
import { useDetectedEditors } from "@/shared/hooks/use-detected-editors";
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

import { useAgentWaiting } from "../lib/agent-waiting";
import { useEditorChoice } from "../lib/cli-workspace/store/terminal-selectors";
import { editorLaunchLabel } from "../lib/editor-launch-label";
import { jumpToSessionDivider, sessionSub, useRoleChatSessions } from "../lib/role-chat-sessions";
import { sessionOfAgentKey } from "../lib/session-of-agent-key";
import { confirmEnd } from "../lib/terminal-close";
import { useAgentTileProblem } from "../lib/agent-tile-problem";
import { agentStopRule, stopItemRule } from "../lib/tile-problems";
import { tileTabLabelsOf, tileTabSessionsOf } from "../lib/tile-tab-rename";
import { closeTileTab } from "../lib/tile-terminal-close";
import {
  chooseAgentTileView,
  OVERRIDDEN_VIEW_REASON,
  useAgentTileView,
  useAgentTileViewOverride,
} from "../stores/agent-tile-view";
import { useAgentStop } from "./agent-stop-dialog";
import { openAgentResult } from "./agent-result-panel";
import {
  agentRowOfKey,
  useAgentRowFields,
  useAgentTileInterrupt,
  useRunningSessionOfAgentKey,
} from "./agent-tile-body";
import { useCliInputNeeded } from "./agent-activity-row";
import { SessionChatCliSwitch } from "./session-chat-cli-switch";
import { tabFaceOfKey } from "./tile-tab-faces";

/** The agent tile's switch: icon only, its tile's view, and the person's choice kept by tile.
 *  Under an override it shows the override's view and takes no choice. */
export function AgentTileSwitch({ tileKey }: { tileKey: string }) {
  const sessionId = useRunningSessionOfAgentKey(tileKey);
  const view = useAgentTileView(tileKey, sessionId);
  const overridden = useAgentTileViewOverride(tileKey) !== null;
  // Its asks come from the needs-you set, as the activity row and the tab read them.
  const inputNeeded = useCliInputNeeded(sessionId);
  if (!sessionId) return null;
  return (
    <SessionChatCliSwitch
      tabId={sessionId}
      sessionId={sessionId}
      mode={view}
      iconOnly
      directOnly
      inputNeeded={inputNeeded}
      disabledReason={overridden ? OVERRIDDEN_VIEW_REASON : null}
      // A click moves the keyboard into the chosen view; an arrow key keeps it on the switch.
      onChange={(next, how) =>
        chooseAgentTileView(tileKey, sessionId, next, how === "pointer" ? "focus" : "keep")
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
function diffKeyOfWorkspace(ws: Workspace | null): string | null {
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
/** The name the agent tab `tileKey` shows: its session's rename, else the agent's name. */
function agentTabName(tileKey: string): string {
  const sessions = tileTabSessionsOf([tileKey], useInboxSessionsStore.getState().sessions);
  const renamed = tileTabLabelsOf(useViewerStore.getState(), [tileKey], sessions)[tileKey];
  return renamed ?? tabFaceOfKey(tileKey).name;
}

export function AgentTileMenu({ tileKey, teamKey }: { tileKey: string; teamKey: string }) {
  const ref = tileRefOfKey(tileKey);
  const found = useInboxSessionsStore(
    useShallow((s) => {
      const at = sessionOfAgentKey(tileKey, s.sessions);
      const row =
        at.state === "unknown" ? undefined : s.sessions?.find((r) => r.handle === at.handle);
      return {
        state: at.state,
        handle: at.state === "unknown" ? "" : at.handle,
        sessionId: at.state === "running" ? at.sessionId : "",
        foreman: isForemanAgent(row?.agent),
        machine: row?.machine ?? null,
      };
    }),
  );
  const row = useAgentRowFields(tileKey, (r) => ({
    listed: r !== undefined,
    alive: r?.alive === true,
    runId: r?.provenance?.runId || r?.outputRunId || null,
    sessionId: r?.sessionId ?? null,
    storyId: r?.provenance?.storyId || null,
  }));
  const { sessionId } = found;
  const roleSessions = useRoleChatSessions(found.handle);
  const { ws, offline } = useAgentHome(sessionId);
  const { problem } = useAgentTileProblem(tileKey);
  const interrupt = useAgentTileInterrupt(tileKey, useAgentWaiting(sessionId) !== null);
  const editor = useEditorChoice();
  const editorSet = editor.id !== "" && (editor.id !== "custom" || editor.customCmd.trim() !== "");
  const detectedEditors = useDetectedEditors(editorSet && editor.id !== "custom");
  const page = useOrgStore((s) =>
    ref?.kind === "agent" ? teamAgentPage(s.orgs, ref.org, ref.team) : null,
  );
  if (ref?.kind !== "agent") return null;

  // A crash inside a shell that still runs is a crash too: the tile's body says so.
  const failed =
    found.state === "exited" || (row.listed && !row.alive) || problem?.kind === "crashed";
  const { runId } = row;
  // The Foreman's tile has no Stop…, and then no separator before it.
  const ends = failed || !found.foreman;
  const stopRule = failed
    ? stopItemRule({ kind: "crashed" })
    : agentStopRule(offline || problem?.kind === "offline", found.machine);
  const diffKey = diffKeyOfWorkspace(ws);
  const cellOfTab = () =>
    cellHoldingTab(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), tileKey);

  return (
    <>
      {interrupt && <DropdownMenuItem onSelect={interrupt}>Interrupt</DropdownMenuItem>}
      {runId && (
        <DropdownMenuItem
          onSelect={() =>
            openAgentResult({
              run_id: runId,
              sessionId: row.alive ? row.sessionId : null,
              story_id: row.storyId,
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
      {page && found.handle && (
        <DropdownMenuItem
          onSelect={() =>
            openAgentFullView({ org: ref.org, team: ref.team, handle: found.handle, page })
          }
        >
          Agent page
        </DropdownMenuItem>
      )}
      {roleSessions.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Sessions</DropdownMenuLabel>
          {roleSessions.map((s, i) => (
            <DropdownMenuItem
              key={s.sessionId}
              data-testid="role-session-item"
              onSelect={() => s.endedAtMs !== null && jumpToSessionDivider(s.sessionId)}
            >
              <span className="flex w-full items-center gap-2">
                {s.endedAtMs === null ? (
                  <Check className="size-3.5" />
                ) : (
                  <span className="size-3.5" />
                )}
                <span>Session {roleSessions.length - i}</span>
                <span className="ml-auto text-xs text-muted-foreground">{sessionSub(s)}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </>
      )}
      {ends && <DropdownMenuSeparator />}
      {!stopRule.shown ? (
        <DropdownMenuItem
          onSelect={() => {
            const cell = cellOfTab();
            if (!cell) return;
            const name = agentTabName(tileKey);
            closeTileTab(teamKey, cell, tileKey, { ask: confirmEnd }).then(
              (result) => closeFailureToast(result, name),
              (rejected: unknown) => closeFailureToast({ rejected }, name),
            );
          }}
        >
          Close tile
        </DropdownMenuItem>
      ) : found.foreman ? null : (
        <DropdownMenuItem
          disabled={stopRule.disabled || !row.listed}
          title={stopRule.reason ?? undefined}
          onSelect={() => {
            const listed = agentRowOfKey(tileKey);
            if (listed) requestTileStop?.(listed);
          }}
        >
          <span className="flex flex-col">
            <span>Stop…</span>
            {stopRule.reason && (
              <span className="text-xs text-muted-foreground">{stopRule.reason}</span>
            )}
          </span>
        </DropdownMenuItem>
      )}
    </>
  );
}
