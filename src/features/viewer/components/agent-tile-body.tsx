// SPDX-License-Identifier: MIT
/**
 * An agent tab's body in a tile: the one chat body (thread, composer, held-output count) over the
 * agent's parked terminal, through the terminal tab body, so Chat covering the CLI or the tile
 * moving never re-creates the xterm. The tile shows its own view (`agent-tile-view.ts`); its
 * Chat | CLI switch sits in the tab bar's controls, so the body draws no caption.
 *
 * The body names its session and whether its tile is focused (`data-session-id`, `data-focused`),
 * as the agent-open timing reads a focused tile's first drawn frame. Back on the CLI after output
 * came in under the chat, the caught-up pill offers the first new line. Until dismissed once, a
 * tip above the activity row says the CLI is one ⌘I away.
 *
 * The chat reads its tile's state (`AgentChatStateContext`): ■ Interrupt in Send's place while a
 * turn runs, and no Waiting line of its own: the activity row says it. While the host's needs-you
 * set holds the agent (`agent-waiting.ts`), the host keeps its body mounted. Under 320 px
 * wide the tile takes its narrow form, the agent with its Chat | CLI in the one bar; under 360 px
 * tall its short form, the last three messages and the composer (`useTileSizeClass`).
 *
 * A headless agent has no terminal: its tile shows the run output, with no composer and no
 * switch. An agent that exited shows the ended placeholder (Resume, Remove), since opening a
 * workspace never launches one; one the session list does not know yet renders nothing.
 *
 * While the agent comes back (`useAgentResume`: "Reconnecting…" as the app starts, "Resuming" as a
 * workspace opens) the body says so over what it has and reports loading, so the host shows the
 * tile's last frame or its skeleton under the label, never a blank tile. An agent the session
 * list still has no row for a while after it was read says it isn't running, with Launch.
 *
 * A key whose handle no session has had shows a live session of its agent (a worker runs under
 * `<name>-<date>`), and the tab takes that session's key (`agent-tab-retarget.ts`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { Button } from "@/components/ui/button";
import { AgentChatStateContext } from "@/features/inbox/components/agent-chat-state";
import { useAllAgentRowsStore } from "@/features/agents/lib/agent-names";
import { useStoryWorktrees } from "@/features/git-sync/lib/use-story-worktrees";
import { goToSession } from "@/features/inbox/actions";
import { ChatOverlayExtrasContext } from "@/features/inbox/components/chat-overlay-extras";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { workspaceLabel } from "@/features/weft/hooks/use-sessions-needing-you";
import { namedRuntimeOf } from "@/shared/lib/agent-runtimes";
import { hasInterrupt, interruptAgent } from "@/shared/lib/interrupt-agent";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { useCarriesAsk } from "@/shared/stores/agent-state-store";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { useTileSizeClass } from "@/shared/tiling/use-tile-size-class";
import type { AgentSessionRow, FrameTeam } from "@/tauri/commands";

import { useCliRepoPath } from "../hooks/use-cli-repo-path";
import { useMergedFacts } from "../hooks/use-merged-facts";
import {
  useSessionHomeWorkspace,
  useSessionOnStrip,
  useSessionTeamKey,
} from "../lib/cli-workspace/store/terminal-selectors";
import { useSessionAiStatus } from "../lib/cli-workspace/store/terminal-tab-selectors";
import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import {
  AgentMissingLine,
  AgentResumeLabel,
  useAgentResume,
  useResumeLoading,
} from "../lib/agent-resume";
import { closeKeyInTiles } from "../lib/tile-key-actions";
import { scopeHoldingCell } from "../lib/tile-scope";
import { isHeadlessSession } from "../lib/agent-row-presentation";
import { agentKeyOfRevision } from "../lib/agent-rows";
import { useAgentWaiting, useKeepWaitingAgents } from "../lib/agent-waiting";
import { retargetAgentTab } from "../lib/agent-tab-retarget";
import {
  handleOfAgentKey,
  liveKeyOfAgentKey,
  runningSessionOfAgentKey,
  shownHandleOfAgentKey,
} from "../lib/session-of-agent-key";
import {
  applyStoredAgentTileView,
  carryAgentTileView,
  useAgentTileView,
} from "../stores/agent-tile-view";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import { AgentCaughtUpPill } from "./agent-caught-up-pill";
import { AgentFlipHint } from "./agent-flip-hint";
import { AgentActivityRow, CrashedComposer, useAgentCrashed } from "./agent-activity-row";
import { AgentRunOutputBody } from "./agent-result-panel";
import { EndedAgentPlaceholder } from "./ended-agent-placeholder";
import { usePermissionStackSlot } from "./permission-card";
import { TerminalTabBody } from "./workspace-terminal-panels";

/** How many of its newest messages a short agent tile's chat keeps. */
const SHORT_TILE_MESSAGES = 3;

/** The agents list's row for the agent `tileKey` names, or undefined, read now. */
export function agentRowOfKey(tileKey: string): AgentSessionRow | undefined {
  const handle = shownHandleOfAgentKey(tileKey, useInboxSessionsStore.getState().sessions);
  const rows = useAgentListProjectionStore.getState().sessions;
  return handle ? rows?.find((row) => row.handle === handle) : undefined;
}

/** `pick` of the agents list's row for the agent `tileKey` names. `pick` returns primitives (or
 *  an object of them, compared shallowly), so a list update about another agent re-renders
 *  nothing here. */
export function useAgentRowFields<T>(
  tileKey: string,
  pick: (row: AgentSessionRow | undefined) => T,
): T {
  // The row of the session the tile shows, which a handoff moves to the successor's handle.
  const handle = useInboxSessionsStore((s) => shownHandleOfAgentKey(tileKey, s.sessions));
  return useAgentListProjectionStore(
    useShallow((s) => pick(handle ? s.sessions?.find((row) => row.handle === handle) : undefined)),
  );
}

/**
 * The agent tile `tileKey`'s Interrupt, or null while it offers none: ■ in its composer, Esc
 * there and ⋯ Interrupt all run it, through the one interrupt path (`interruptAgent`). Offered
 * only while `hasInterrupt` holds (a live agent on this Mac whose CLI has an interrupt key, so
 * never a headless one), a turn is running, and the agent is not `waiting` on the person, who
 * gets Send instead. It stops the turn and never ends the agent. Its identity holds while it
 * stays offered, so a holder does not render again.
 */
export function useAgentTileInterrupt(tileKey: string, waiting: boolean): (() => void) | null {
  const row = useAgentRowFields(tileKey, (r) =>
    r
      ? {
          kind: r.kind,
          sessionId: r.sessionId,
          alive: r.alive,
          hasAgent: r.hasAgent,
          machineId: r.machineId,
          agentKey: agentKeyOfRevision(r.agentRevision),
          cli: r.detected?.cli ?? null,
        }
      : null,
  );
  const agentKey = row?.agentKey ?? null;
  const defined = useAllAgentRowsStore(
    (s) => s.rows?.find((agent) => agent.key === agentKey)?.runtime,
  );
  // No Claude fallback, as the agents list's Interrupt: an unknown runtime has no interrupt key.
  const runtime = row ? (defined ?? namedRuntimeOf(agentKey, row.cli)) : undefined;
  const status = useSessionAiStatus(row?.sessionId ?? "");
  const turn = status === "running" || status === "thinking";
  const offered = !!row && !!runtime && hasInterrupt(row, runtime) && turn && !waiting;
  const interrupt = useCallback(() => {
    const listed = agentRowOfKey(tileKey);
    if (listed && runtime) interruptAgent(listed, runtime);
  }, [tileKey, runtime]);
  return offered ? interrupt : null;
}

/** The running session of the agent `tileKey` names, or "" (exited, unknown, not read). */
export function useRunningSessionOfAgentKey(tileKey: string): string {
  return useInboxSessionsStore((s) => runningSessionOfAgentKey(tileKey, s.sessions) ?? "");
}

/** The running session of the agent tile `leafId`: a tile key, or a cell of the team on screen
 *  whose shown tab is one. Null for a tile that is not an agent or whose agent has exited. */
export function agentTileSession(leafId: string): string | null {
  let key = leafId;
  if (tileKindOf(key) !== "agent") {
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, getActiveTeamKey());
    key = tabsOf(cells, leafId).active;
  }
  if (!key || tileKindOf(key) !== "agent") return null;
  return runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
}

export function AgentTileBody({
  tileKey,
  context,
  place,
}: {
  tileKey: string;
  context: TileBodyContext;
  place: { team: FrameTeam | null };
}) {
  const headless = useAgentRowFields(tileKey, (row) => row !== undefined && isHeadlessSession(row));
  const running = useRunningSessionOfAgentKey(tileKey);
  const resume = useAgentResume(tileKey, { headless, running });
  useResumeLoading(context, resume);
  const label =
    resume === "missing" ? (
      <AgentMissingLine tileKey={tileKey} />
    ) : resume ? (
      <AgentResumeLabel resume={resume} />
    ) : null;
  // The team whose tree the tile was in when it first mounted: a key in one team's tile never
  // shows another team's agent.
  const tileTeam = place.team ? buildTeamKey(place.team.org, place.team.team) : null;
  // A key no session has had points at its agent's live session: the tab takes that session's
  // own key, so the session keeps one key wherever it shows.
  const ownKey = useInboxSessionsStore((s) => liveKeyOfAgentKey(tileKey, s.sessions));
  useEffect(() => {
    if (ownKey && tileTeam) retargetAgentTab(tileTeam, tileKey, ownKey);
  }, [ownKey, tileKey, tileTeam]);
  const listed = headless ? "" : running;
  // The session list is read again as agents start and end; a read that has no row for this agent
  // yet (Resuming, not yet missing) keeps the pane on the session it last showed, so the chat and
  // the terminal never unmount for a list that is about to name it again.
  const [lastListed, setLastListed] = useState("");
  if (listed && listed !== lastListed) setLastListed(listed);
  const tabId = listed || (resume === "resuming" ? lastListed : "");
  const teamKey = useSessionTeamKey(tabId);
  const view = useAgentTileView(tileKey, tabId);
  const focused = useAgentTileFocused(tileKey, tileTeam);
  const chatSlot = usePermissionStackSlot(tileKey, tileTeam);
  const carriesAsk = useCarriesAsk(tabId);
  const cardShown = !!chatSlot && carriesAsk;
  const [focusWithin, setFocusWithin] = useState(false);
  const { short } = useTileSizeClass();
  const waiting = useAgentWaiting(tabId);
  const interrupt = useAgentTileInterrupt(tileKey, waiting !== null);
  const lastMessages = short ? SHORT_TILE_MESSAGES : null;
  const chatState = useMemo(
    // The activity row above the composer already says "Waiting for you · ‹question›", so the
    // chat draws no second Waiting line in a tile.
    () => ({ interrupt, waiting: null, lastMessages }),
    [interrupt, lastMessages],
  );
  useKeepWaitingAgents();
  const name = useAgentRowFields(tileKey, (row) => row?.displayName || row?.handle || "");
  // The agent's session shows on a workspace strip, not in this tile: the tile says where it is
  // rather than drawing nothing. A Hidden one moves in here (`settleRestoredTerminals`).
  const shownElsewhere = useSessionOnStrip(tabId);
  const crashed = useAgentCrashed(tabId);
  const live = focused || focusWithin;
  const extras = useMemo(
    () => ({
      activity: tabId ? (
        <>
          <AgentFlipHint />
          <AgentActivityRow tileKey={tileKey} sessionId={tabId} live={live} cardShown={cardShown} />
        </>
      ) : null,
      composerClosed: crashed ? <CrashedComposer name={name || "The agent"} /> : null,
    }),
    [tileKey, tabId, live, cardShown, crashed, name],
  );
  // In a tile, the view the person left it on comes back as it mounts.
  // A handoff moves the tile to the successor's session: the view carries over with it.
  const lastTab = useRef("");
  useEffect(() => {
    if (!tabId) return;
    if (lastTab.current && lastTab.current !== tabId) carryAgentTileView(lastTab.current, tabId);
    lastTab.current = tabId;
    applyStoredAgentTileView(tileKey, tabId);
  }, [tileKey, tabId]);

  if (headless) {
    return tileTeam ? (
      <HeadlessAgentTileBody tileKey={tileKey} teamKey={tileTeam} context={context} />
    ) : null;
  }
  if (!tabId && tileTeam && !label) return <EndedAgentTile tileKey={tileKey} teamKey={tileTeam} />;
  if (!tabId || !teamKey || teamKey !== tileTeam) return label;
  return (
    <div
      data-session-id={tabId}
      data-focused={focused || focusWithin ? "true" : undefined}
      data-waiting={waiting ? "true" : undefined}
      className="relative flex h-full min-h-0 flex-col"
      onFocus={() => setFocusWithin(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
      }}
    >
      <AgentChatStateContext.Provider value={chatState}>
        <ChatOverlayExtrasContext.Provider value={extras}>
          {shownElsewhere ? (
            <AgentShownElsewhere name={name} sessionId={tabId} />
          ) : (
            <TerminalTabBody
              teamKey={teamKey}
              tabId={tabId}
              context={context}
              chatShown={view === "chat"}
              chatSlot={chatSlot}
            />
          )}
        </ChatOverlayExtrasContext.Provider>
      </AgentChatStateContext.Provider>
      <AgentCaughtUpPill sessionId={tabId} shown={view === "cli"} />
      {label}
    </div>
  );
}

/** An agent tile whose agent's session shows on a workspace strip: where it is, and a button that
 *  goes there. The session shows in one place at a time, so the tile never draws a second, blank
 *  copy. */
function AgentShownElsewhere({ name, sessionId }: { name: string; sessionId: string }) {
  const where = workspaceLabel(useSessionHomeWorkspace(sessionId));
  const handle = useInboxSessionsStore(
    (s) => s.sessions?.find((row) => row.sessionId === sessionId)?.handle,
  );
  return (
    <div
      data-agent-shown-elsewhere={sessionId}
      className="flex h-full flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground"
    >
      {`${name || "This agent"}'s terminal shows in ${where}.`}
      <Button
        size="sm"
        variant="outline"
        data-testid="agent-shown-elsewhere-go"
        onClick={() => void goToSession(handle ?? sessionId)}
      >
        Go to it
      </Button>
    </div>
  );
}

/** Whether the tile-focus store focuses the cell that holds `tileKey` in `teamKey`'s tiles, in
 *  the scope whose tree holds it. */
function useAgentTileFocused(tileKey: string, teamKey: string | null): boolean {
  const cell = useTileCellTabs((s) =>
    teamKey ? cellHoldingTab(cellsOfTeam(s.byTeam, teamKey), tileKey) : null,
  );
  const scope = useViewerStore((s) =>
    teamKey ? scopeHoldingCell(s, teamKey, cell ?? tileKey) : null,
  );
  const focused = useTileFocus((s) => (scope ? focusOfTeam(s.byTeam, scope).focused : null));
  return focused !== null && (focused === tileKey || focused === cell);
}

/** A headless agent's tile: its run's output, live while it runs. */
function HeadlessAgentTileBody({
  tileKey,
  teamKey,
  context,
}: {
  tileKey: string;
  teamKey: string;
  context: TileBodyContext;
}) {
  const repoPath = useCliRepoPath(teamKey);
  const run = useAgentRowFields(tileKey, (row) => ({
    runId: row?.provenance?.runId || row?.outputRunId || null,
    sessionId: row?.alive ? row.sessionId : null,
    storyId: row?.provenance?.storyId || null,
  }));
  return (
    <div data-agent-tile-run={tileKey} className="flex h-full min-h-0 flex-col">
      <AgentRunOutputBody
        teamKey={teamKey}
        repoPath={repoPath}
        visible={context.visible}
        run={run}
      />
    </div>
  );
}

/** The tile of an agent whose session ended: its placeholder. Nothing while the agent is not an
 *  ended one (the session list is not read, or does not list it). */
function EndedAgentTile({ tileKey, teamKey }: { tileKey: string; teamKey: string }) {
  const handle = handleOfAgentKey(tileKey);
  const ended = useInboxSessionsStore(
    useShallow((s) => {
      const row = handle ? s.sessions?.find((r) => r.handle === handle) : undefined;
      return row?.state === "exited" ? { name: row.displayName, story: row.story ?? null } : null;
    }),
  );
  const row = useAgentListProjectionStore((s) =>
    handle ? s.sessions?.find((r) => r.handle === handle) : undefined,
  );
  // A story agent's worktree is gone once the loaded worktree list holds none for its story (it
  // merged). While the list loads, or after its read failed, nothing is claimed and Resume stays.
  const worktrees = useStoryWorktrees(ended?.story ?? "", false);
  const rosterRead = useWorktreeRosterStore((s) => s.rows !== null && s.error === null);
  const isGone = !!ended?.story && rosterRead && worktrees.rows.length === 0;
  const merged = useMergedFacts(ended?.story ?? "", isGone);
  if (!ended) return null;
  const gone = isGone ? { pr: merged.pr } : null;
  return (
    <EndedAgentPlaceholder
      teamKey={teamKey}
      name={ended.name}
      storyId={ended.story}
      row={row}
      worktreeGone={gone}
      onRemove={() => closeKeyInTiles(teamKey, tileKey)}
    />
  );
}
