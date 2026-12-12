// SPDX-License-Identifier: MIT
/**
 * An agent tab's parts in its tile's tab bar: its Chat | CLI flip, the other view's icon in the
 * same place in both views, and its ⋯ rows: the other view first while the bar has no room for
 * the flip, then Interrupt while a turn runs, Summary, Editor, Diff,
 * Agent page, its live sessions while it has several (a pick shows that one), then Stop… after
 * a separator). Stop… asks first, through the agents list's
 * confirmation; the dialog lives in `AgentTileStopHost`, mounted once beside the tiles, since a
 * menu's items unmount as it closes. A failed agent's ⋯ has no Stop…: it reads Close tile, for an
 * agent the tile shows crashed as well as one that has ended. An agent on an offline machine keeps
 * Stop… dimmed with the reason. The Foreman's tile has no Stop…: it is stopped from its page.
 */
import { Check, MessageSquare, SquareTerminal } from "lucide-react";
import { AGENT_STATUS_WORDS } from "@/shared/lib/agent-status-config";
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { heldLabel } from "@/features/inbox/components/chat-cli-switch";
import { useTabInboxCounts } from "@/features/inbox/hooks/use-tab-inbox-unread";
import { useHeldLines } from "../stores/held-output-store";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { isForemanAgent } from "@/features/foreman/open-foreman";
import { sayIfCloseFails } from "@/features/shell/lib/close-failure-toast";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { openAgentFullView, teamAgentPage } from "@/features/inbox/lib/agent-full-view";
import { useDetectedEditors } from "@/shared/hooks/use-detected-editors";
import { openInEditorFromCwd } from "@/shared/lib/open-in-editor";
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

import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";

import { useAgentWaiting } from "../lib/agent-waiting";
import { useEditorChoice } from "../lib/cli-workspace/store/terminal-selectors";
import { editorLaunchLabel } from "../lib/editor-launch-label";
import { jumpToSessionDivider, sessionSub, useRoleChatSessions } from "../lib/role-chat-sessions";
import { retargetAgentTab } from "../lib/agent-tab-retarget";
import {
  liveSessionsOfAgentKey,
  sessionOfAgentKey,
  terminalTileKeyOf,
} from "../lib/session-of-agent-key";
import { openKeyInTiles } from "../lib/tile-key-actions";
import { confirmEnd } from "../lib/terminal-close";
import { useAgentTileProblem } from "../lib/agent-tile-problem";
import { agentStopRule, stopItemRule } from "../lib/tile-problems";
import { tileTabDisplayNamesOf, tileTabLabelsOf, tileTabSessionsOf } from "../lib/tile-tab-rename";
import { diffKeyOfWorkspace } from "../lib/workspace-diff-key";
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

/** The agent tab's Chat | CLI flip in its tile's bar: one icon, the view the tile is not showing,
 *  in the same place in both views. It sits in the bar, not in the chat, so the CLI keeps a way
 *  back to the chat. In a narrow bar it drops first, so the group's –, □ and × keep their room;
 *  the ⋯ row naming the other view and ⌘I still switch. Under an override it is dimmed with its
 *  reason. */
export function AgentTileSwitch({ tileKey }: { tileKey: string }) {
  const sessionId = useRunningSessionOfAgentKey(tileKey);
  const view = useAgentTileView(tileKey, sessionId);
  const overridden = useAgentTileViewOverride(tileKey) !== null;
  // Its asks come from the needs-you set, as the activity row and the tab read them.
  const inputNeeded = useCliInputNeeded(sessionId);
  const fit = useTabBarFit();
  if (!sessionId || !fit.folders) return null;
  return (
    <SessionChatCliSwitch
      tabId={sessionId}
      sessionId={sessionId}
      mode={view}
      single
      directOnly
      agent
      inputNeeded={inputNeeded}
      disabledReason={overridden ? OVERRIDDEN_VIEW_REASON : null}
      // A click moves the keyboard into the chosen view; an arrow key keeps it on the switch.
      onChange={(next, how) =>
        chooseAgentTileView(tileKey, sessionId, next, how === "pointer" ? "focus" : "keep")
      }
    />
  );
}

/** The agent tile's ⋯ row for the other view, first, while its bar has no room for the flip:
 *  "Chat" while the CLI shows, "CLI" while the chat does, with the key (⌘I). Chat says its unread
 *  mail and CLI that it needs input, or the lines it held, in quiet text. Under an override it is
 *  dimmed with its reason, and a pick takes no choice. */
function AgentViewRow({ tileKey }: { tileKey: string }) {
  const sessionId = useRunningSessionOfAgentKey(tileKey);
  const view = useAgentTileView(tileKey, sessionId);
  const overridden = useAgentTileViewOverride(tileKey) !== null;
  // Its asks come from the needs-you set, as the activity row and the tab read them.
  const inputNeeded = useCliInputNeeded(sessionId);
  const counts = useTabInboxCounts(sessionId);
  const heldLines = useHeldLines(sessionId);
  const key = useEffectiveShortcut("viewer.toggle-agent-inbox");
  const fit = useTabBarFit();
  if (!sessionId || fit.folders) return null;
  const to = view === "chat" ? "cli" : "chat";
  // What the CLI holds shows only while the chat covers it.
  const note =
    to === "chat"
      ? counts.direct > 0
        ? `${counts.direct} unread`
        : null
      : inputNeeded
        ? AGENT_STATUS_WORDS.paused
        : heldLines > 0
          ? heldLabel(heldLines)
          : null;
  const Icon = to === "chat" ? MessageSquare : SquareTerminal;
  return (
    <>
      <DropdownMenuItem
        disabled={overridden}
        title={overridden ? OVERRIDDEN_VIEW_REASON : undefined}
        aria-keyshortcuts={key ? ariaKeyshortcuts(key) : undefined}
        data-agent-view-row={to}
        onSelect={() => chooseAgentTileView(tileKey, sessionId, to, "focus")}
      >
        <Icon aria-hidden />
        {to === "chat" ? "Chat" : "CLI"}
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
        {key && (
          <DropdownMenuShortcut aria-hidden>{formatKeystrokeDisplay(key)}</DropdownMenuShortcut>
        )}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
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

/** The name the agent tab `tileKey` shows: its session's rename, else the name it is listed under, else
 *  its key's. */
function agentTabName(tileKey: string): string {
  const rows = useInboxSessionsStore.getState().sessions;
  const sessions = tileTabSessionsOf([tileKey], rows);
  const names = tileTabDisplayNamesOf([tileKey], rows);
  const renamed = tileTabLabelsOf(useViewerStore.getState(), [tileKey], sessions, names)[tileKey];
  return renamed ?? tabFaceOfKey(tileKey).name;
}

/** The agent's ⋯ rows, after the tab's own. `teamKey` is the team whose tiles hold the tab. */
/** The agent tile's ⋯ rows for its agent's live sessions, while it has more than one: each by its
 *  name and workspace, the one the tile shows checked. A pick shows that session in this tab; one
 *  another tile shows already is shown there instead. */
function LiveSessionRows({ tileKey, teamKey }: { tileKey: string; teamKey: string }) {
  const rows = useInboxSessionsStore((s) => s.sessions);
  const live = useMemo(
    () =>
      liveSessionsOfAgentKey(tileKey, rows).map((r) => ({
        sessionId: r.sessionId ?? "",
        label: r.displayName || r.handle,
        workspace: r.story || r.workspace || "",
        key: terminalTileKeyOf(r.sessionId ?? "", rows),
      })),
    [tileKey, rows],
  );
  const shown = useRunningSessionOfAgentKey(tileKey);
  if (live.length < 2) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Live sessions</DropdownMenuLabel>
      {live.map((s) => (
        <DropdownMenuItem
          key={s.sessionId}
          data-testid="agent-live-session-item"
          onSelect={() => {
            if (s.key !== tileKey && !retargetAgentTab(teamKey, tileKey, s.key))
              openKeyInTiles(teamKey, s.key);
          }}
        >
          <span className="flex w-full items-center gap-2">
            {s.sessionId === shown ? <Check className="size-3.5" /> : <span className="size-3.5" />}
            <span>{s.label}</span>
            {s.workspace && (
              <span className="ml-auto text-xs text-muted-foreground">{s.workspace}</span>
            )}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  );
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
      <AgentViewRow tileKey={tileKey} />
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
            // A tile with no tabs of its own beside it: the diff opens like any other tile.
            else openKeyInTiles(teamKey, diffKey);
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
      <LiveSessionRows tileKey={tileKey} teamKey={teamKey} />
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
            sayIfCloseFails(
              closeTileTab(teamKey, cell, tileKey, { ask: confirmEnd }),
              agentTabName(tileKey),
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
