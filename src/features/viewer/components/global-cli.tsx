// SPDX-License-Identifier: MIT
import { useTerminalThemeConfig } from "@/themes/use-terminal-theme";
import { useCallback, useMemo } from "react";

import { readEpicRepos, setEpicRepos } from "@/tauri/commands";
import { useInstanceCount } from "@/shared/hooks/use-instance-count";
import { useTeamContentContext } from "@/shared/hooks/use-team-content-context";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { parseSyntheticRepoKey, workspaceReposForTeam } from "@/shared/lib/build-synthetic-repo";
import { parseTeamKey } from "@/shared/lib/team-key";
import { OwningScopeProvider, useMountedScopes } from "@/shared/lib/warm-scopes";
import { isEpicShellWorkspace } from "@/shared/lib/workspace-predicates";
import { useOrgStore } from "@/shared/stores/org-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { startAgentInTeam } from "@/features/weft/lib/open-fresh-agent";
import {
  TiledTerminalReconcile,
  WorkspaceTileCloseRule,
  useTilesFlag,
} from "@/features/shell/components/tile-host-mount";
import { WorkspaceSlot } from "@/features/shell/slots/workspace-slot";
import { useLandmark } from "@/shared/tiling/landmarks";

import {
  useActiveForegroundTileCount,
  useActiveWorkspaceId,
  useOpeningWorkspaceId,
  useSoftClosedForTeam,
} from "../lib/cli-workspace/store/terminal-selectors";
import { useCliRepoPath } from "../hooks/use-cli-repo-path";
import { CliDragStaleContext, useCliDragStale } from "../lib/cli-drag-scope";
import { isTerminalColumnShown } from "../lib/terminal-column";
import { resolveEpicCommandContext } from "../lib/epic-workspace-opener";
import { buildEpicDocPathIndex } from "../lib/group-workspaces-by-epic";
import { resolveEpicDocPath as resolveEpicDocPathFor } from "../lib/resolve-epic-doc-path";
import { syncEpicWorktreesAfterRepoChange } from "../lib/sync-epic-worktrees-after-repo-change";
import { useTeamTree } from "../lib/team-surface-store";
import { useEpicRepoOverlay } from "../lib/use-epic-repo-overlay";
import { useWorkspaceBarCallbacks } from "../hooks/use-workspace-bar-callbacks";
import { useWorkspaceCycleIntercept } from "../hooks/use-workspace-cycle-intercept";
import { AgentRunOutputHost } from "./agent-run-output-host";
import { EpicRepoOverlay } from "./epic-repo-overlay";
import { TerminalEmptyState } from "./terminal-empty-state";
import { EmptyWorkspaceCell } from "@/features/shell/components/empty-workspace-cell";
import { StoryWorkspaceHeader } from "./workspace-header";
import { WorkspaceInitOverlay, WorkspaceTerminalPanels } from "./workspace-terminal-panels";

/** The teams whose grid the CLI keeps mounted: the active one plus the other warm ones, in the
 *  order the teams were opened so a switch never reorders (and so never remounts) a grid. */
function useCliTeams(activeTeam: string | null): string[] {
  const warm = useMountedScopes(useViewerStore((s) => s.openedTeams));
  return useMemo(
    () => (activeTeam === null ? [] : warm.includes(activeTeam) ? warm : [...warm, activeTeam]),
    [warm, activeTeam],
  );
}

/**
 * The one CLI of the window, mounted once in the shell's workbench. It always shows the active
 * team (`teamKey`; null with no active team, when it shows nothing): its tiles, or its empty
 * state. This host stays mounted across team switches, and so do the grids of the warm teams:
 * each sits in its own wrapper that is only hidden while another team is active (the wrapper
 * never moves), so a switch between warm teams attaches, detaches and re-measures no terminal.
 * A team that falls out of the warm set unmounts its grid; its displays are parked in the
 * terminal manager with their PTYs running.
 *
 * With tiles on, the tile host draws the active team's workspaces as leaves of its tree and owns
 * every terminal body; each team keeps only its empty state and overlays here, over the host.
 * While the section is hidden (`hostTiles` off) no tile host mounts, here or over the content
 * area, and the section draws no terminal body. Its orphan reconcile stays mounted either way,
 * so a tiled terminal no tile holds (a closed satellite's) returns to its tray at once, not when
 * the section next shows.
 * While the flag is read the section shows a skeleton and mounts neither, so no terminal mounts
 * twice.
 */
export function GlobalCli({
  teamKey,
  hostTiles = true,
}: {
  teamKey: string | null;
  /** With tiles on, whether the tile host mounts here: while the section shows. */
  hostTiles?: boolean;
}) {
  useInstanceCount("cli");
  const repoPath = useCliRepoPath(teamKey);
  const teams = useCliTeams(teamKey);
  const tiles = useTilesFlag();
  // AC-20: capture-phase intercept of Cmd+Opt+] / Cmd+Opt+[ inside the CLI, so xterm.js doesn't
  // read them as escape sequences. One CLI, so one listener: each key runs once.
  useWorkspaceCycleIntercept(teamKey ? repoPath : null);
  // An F6 stop while the section shows. A group, not a landmark: it holds the tiles' `main`.
  const landmarkRef = useLandmark("cli", hostTiles);

  return (
    <div
      ref={landmarkRef}
      role="group"
      aria-label="CLI workspace"
      // CLI_HOST_SELECTOR: the one host the CLI's focus checks and terminal scans are scoped to.
      data-xterm-host
      data-repo-path={repoPath}
      data-testid="global-cli"
      className="flex flex-col h-full flex-1 min-w-0"
    >
      {/* The tiles, or the empty state, with the overlays that cover them (the epic repos, the
          opening workspace, an opened run's output) layered on top so the PTYs underneath
          survive. */}
      {tiles === null ? (
        <div data-testid="global-cli-skeleton" aria-busy="true" className="flex-1 min-h-0" />
      ) : tiles ? (
        <>
          <TiledTerminalReconcile />
          <WorkspaceTileCloseRule teamKey={teamKey} />
          {/* A story workspace's header: an F6 stop after the nav and before the tiles. */}
          {hostTiles && <StoryWorkspaceHeader teamKey={teamKey} />}
          <div className="relative flex flex-col flex-1 min-h-0">
            {hostTiles && (
              <WorkspaceSlot area="bottom" primary landmark="tiles" teamKey={teamKey} />
            )}
            {teams.map((tk) => (
              <CliTeam key={tk} teamKey={tk} active={tk === teamKey} hosted />
            ))}
          </div>
        </>
      ) : (
        teams.map((tk) => <CliTeam key={tk} teamKey={tk} active={tk === teamKey} />)
      )}
    </div>
  );
}

function CliTeam({
  teamKey,
  active,
  hosted = false,
}: {
  teamKey: string;
  active: boolean;
  /** The tile host draws the team's terminals: this keeps only what covers them, and lets the
   *  pointer through to the host everywhere else. */
  hosted?: boolean;
}) {
  const repoPath = useCliRepoPath(teamKey);
  const outerStale = useCliDragStale();
  return (
    // A hidden grid is never a drop target (its ids may repeat the shown team's).
    <CliDragStaleContext value={outerStale || !active}>
      <div
        data-cli-team={teamKey}
        className={
          hosted
            ? "pointer-events-none relative flex flex-col flex-1 min-h-0 [&>*]:pointer-events-auto"
            : "relative flex flex-col flex-1 min-h-0"
        }
        style={active ? undefined : { display: "none" }}
      >
        <OwningScopeProvider scope={teamKey}>
          <GlobalCliBody teamKey={teamKey} repoPath={repoPath} active={active} hosted={hosted} />
        </OwningScopeProvider>
      </div>
    </CliDragStaleContext>
  );
}

function GlobalCliBody({
  teamKey,
  repoPath,
  active,
  hosted,
}: {
  teamKey: string;
  repoPath: string;
  /** The team is the one on screen: a warm team's grid stays mounted but is not shown. */
  active: boolean;
  /** The tile host draws the team's terminals, so this draws no panels. */
  hosted: boolean;
}) {
  const workspaces = useTeamWorkspaces(teamKey);
  const activeWorkspaceId = useActiveWorkspaceId(teamKey);
  const activeWorkspaceObj = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );
  const terminalShown = useViewerStore(isTerminalColumnShown) && active;
  const terminalThemeName = useTerminalThemeConfig();
  const teamContent = useTeamContentContext(teamKey);
  const workspaceBarCallbacks = useWorkspaceBarCallbacks(teamKey);
  const setWorkspacePaletteOpen = useUiStore((s) => s.setWorkspacePaletteOpen);
  // SW-SO-1: a story open whose record has not landed yet (null once it has).
  const openingWorkspaceId = useOpeningWorkspaceId(teamKey);
  // The team's minimized (closed but still running) workspaces: an empty CLI says how many
  // still run there.
  const softClosedForTeam = useSoftClosedForTeam(teamKey);
  const backgroundCount = Object.keys(softClosedForTeam ?? {}).length;
  // SW-EW-18 AC-8 / SW-EW-40: no foreground tiles in the active slot (a selected epic with no
  // open member included) shows a real empty state, never a spawnable bare terminal.
  // With the host drawing, a tile in its tree (a doc, a shell moved into a tile) is never covered.
  const hostHoldsTiles = useViewerStore(
    (s) => hosted && selectForegroundTileRoot(s, teamKey) !== null,
  );
  const isEmptyTerminal = useActiveForegroundTileCount(teamKey) === 0 && !hostHoldsTiles;
  // The story workspace the empty section belongs to, open or kept after its last tile closed.
  const activeOrKept =
    activeWorkspaceObj ??
    (activeWorkspaceId === undefined
      ? undefined
      : softClosedForTeam?.[activeWorkspaceId]?.workspace);
  const emptyStory = activeOrKept?.kind === "story" ? activeOrKept : null;

  // SW-EW-9 / SW-EW-15: the epic repos overlay over an epic workspace's terminal. The add picker
  // draws from the team's attached source repos; "needs clone" from the config's local paths.
  const orgs = useOrgStore((s) => s.orgs);
  const workspaceRepos = useOrgStore((s) => s.workspaceRepos);
  const teamSourceRepos = useMemo(() => {
    const { orgSlug, teamName } = parseTeamKey(teamKey);
    const team = orgs.find((o) => o.slug === orgSlug)?.teams.find((t) => t.name === teamName);
    return (team?.source_repos ?? []).map((s) => `${s.owner}/${s.repo}`);
  }, [orgs, teamKey]);
  const clonedRepos = useMemo(() => {
    const set = new Set<string>();
    for (const r of workspaceReposForTeam(workspaceRepos, teamKey)) {
      const parsed = parseSyntheticRepoKey(r.repoPath);
      if (parsed && r.localPath) set.add(`${parsed.owner}/${parsed.repo}`);
    }
    return set;
  }, [workspaceRepos, teamKey]);
  // The team's pipeline tree, as its team view published it: no second scan.
  const tree = useTeamTree(teamKey);
  const epicDocPathIndex = useMemo(() => buildEpicDocPathIndex(tree), [tree]);
  // Resolve an epic's doc path, record-first (SW-EW-15): a slug-less epic workspace's tree never
  // scans, so the record threaded at open time is the truth. The focused workspace comes first,
  // so two epics sharing a leaf dir name resolve to the one the CLI shows.
  const resolveEpicDocPath = useCallback(
    (epicDirPath: string) => {
      const records = useViewerStore.getState().workspaces[teamKey] ?? [];
      const ordered = activeWorkspaceObj ? [activeWorkspaceObj, ...records] : records;
      return resolveEpicDocPathFor(ordered, epicDocPathIndex, epicDirPath);
    },
    [epicDocPathIndex, teamKey, activeWorkspaceObj],
  );
  const handleReadEpicRepos = useCallback(
    async (epicDirPath: string) => readEpicRepos(resolveEpicDocPath(epicDirPath)),
    [resolveEpicDocPath],
  );
  const handleSetEpicRepos = useCallback(
    async (epicDirPath: string, repos: string[], opts: { assemble: boolean }) => {
      const docPath = resolveEpicDocPath(epicDirPath);
      // Write the source of truth; the returned list re-renders the card at once.
      const next = await setEpicRepos(docPath, repos);
      // Fire-and-forget: sync the worktrees to the new repo set (an add assembles, a remove
      // reconciles). The write above already succeeded whatever the worktrees do.
      const { orgSlug, teamName } = parseTeamKey(teamKey);
      const ctx = resolveEpicCommandContext({ orgSlug, team: teamName ?? "_none" });
      syncEpicWorktreesAfterRepoChange(ctx, docPath, opts);
      return next;
    },
    [resolveEpicDocPath, teamKey],
  );
  const presentWorkspaceIds = useMemo(() => workspaces.map((w) => w.id), [workspaces]);
  // A warm team's hidden grid reads and draws no overlay: it is not on screen.
  const epicRepoOverlay = useEpicRepoOverlay(
    active ? activeWorkspaceObj : null,
    presentWorkspaceIds,
    handleReadEpicRepos,
    teamKey,
  );

  const canStartAgent =
    !!activeWorkspaceObj ||
    (activeWorkspaceId !== undefined && !!softClosedForTeam?.[activeWorkspaceId]) ||
    teamContent.kind === "ready";
  const startAgentUnavailable =
    teamContent.kind === "loading"
      ? "Loading team content…"
      : teamContent.kind === "no-teams"
        ? "Create a team to start an agent."
        : "Team content is unavailable. Open or refresh this team to start an agent.";

  return (
    <>
      {isEmptyTerminal && hosted && emptyStory?.storyId ? (
        // Tiles on: a story workspace whose every tile closed says so, in its own cell.
        <EmptyWorkspaceCell
          teamKey={teamKey}
          storyId={emptyStory.storyId}
          storyFilePath={emptyStory.storyFilePath ?? ""}
        />
      ) : isEmptyTerminal ? (
        <TerminalEmptyState
          onOpenWorkspace={() => setWorkspacePaletteOpen(true)}
          onStartAgent={() => startAgentInTeam(teamKey)}
          startAgentUnavailable={canStartAgent ? undefined : startAgentUnavailable}
          backgroundCount={backgroundCount}
        />
      ) : hosted ? null : (
        <WorkspaceTerminalPanels
          teamKey={teamKey}
          shown={terminalShown}
          teamHidden={!active}
          repoPath={repoPath}
          onOpenStoryDoc={workspaceBarCallbacks.onOpenStoryDoc}
          onStoryStatusChange={workspaceBarCallbacks.onStoryStatusChange}
        />
      )}
      {active &&
        isEpicShellWorkspace(activeWorkspaceObj) &&
        activeWorkspaceObj?.epicDirPath &&
        epicRepoOverlay.isOpen(activeWorkspaceObj.id) && (
          <EpicRepoOverlay
            key={`${teamKey}\0${activeWorkspaceObj.id}`}
            epicDirPath={activeWorkspaceObj.epicDirPath}
            teamSourceRepos={teamSourceRepos}
            clonedRepos={clonedRepos}
            onReadEpicRepos={handleReadEpicRepos}
            onSetEpicRepos={handleSetEpicRepos}
            onClose={() => epicRepoOverlay.close(activeWorkspaceObj.id)}
          />
        )}
      {/* SW-SO-1 / SW-FX-69: the pre-record "opening" overlay covers only an empty CLI, so live
          tiles stay visible while an additive open runs; it hands off to the in-tile overlay
          the moment the workspace record lands. Cancel aborts the open. */}
      {openingWorkspaceId && isEmptyTerminal && (
        <WorkspaceInitOverlay
          kind="story"
          identity={openingWorkspaceId}
          setupLabel="Checking worktree…"
          announce="Setting up worktree"
          themeConfig={terminalThemeName}
          onCancel={() =>
            useViewerStore.getState().cancelWorkspaceOpen(teamKey, openingWorkspaceId)
          }
        />
      )}
      {/* An opened run's output covers the tiles instead of replacing them, so the live
          terminals underneath keep their PTYs and come back unchanged on close. */}
      <AgentRunOutputHost teamKey={teamKey} repoPath={repoPath} visible={terminalShown} />
    </>
  );
}
