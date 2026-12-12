// SPDX-License-Identifier: MIT
/**
 * A new shell or agent in a tile, with the tiles flag on: ⌘D opens a shell in a new tile right of
 * the focused tile, and + New tab's Terminal and Agent… rows open one as a tile's front tab. It
 * starts as a tab of the team's active workspace, as ⌘T's shell or the new terminal chooser's
 * agent does, then moves into the tile through the one open of a terminal into a tile
 * (`openTerminalInTile`), the same session. The open is recorded once for layout undo as it
 * happens; once the tile shows it, keyboard focus goes to it.
 *
 * ⌘T over a focused tile that holds an agent opens a shell as that tile's front tab, on this Mac
 * even when the agent runs on another machine or that machine is offline. The tile's workspace
 * and window own it, so it is not also a tab of the CLI workspace.
 *
 * With the flag off, no tile on screen, or focus on a workspace's own terminals, nothing opens
 * here and its caller runs today's action (⌘D's split of the CLI workspace grid, ⌘T's new
 * terminal tab).
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { launchAgentInWorkspace } from "@/features/story-launch/story-agent-launch";
import { getErrorMessage } from "@/shared/lib/error-message";
import { logger } from "@/shared/lib/logger";
import { activeWorkspaceIdForTeam, getActiveTeamKey } from "@/shared/lib/team-key";
import { postStatusLine } from "@/shared/stores/status-line-store";
import {
  createTerminalTab,
  selectScopeTileRoot,
  selectSessionHome,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { openTab, tabsOf } from "@/shared/tiling/tile-tabs";

import {
  focusTileCell,
  focusedTabTileOf,
  recordTileLayoutChange,
  tileForNewTab,
  tileKeysOn,
  tileLayoutOf,
  tileNameOf,
} from "./tile-key-actions";
import { terminalTileKeyOf } from "./session-of-agent-key";
import { onceTerminalShown, onceTiles } from "./tile-shown-wait";
import { openTerminalInTile, type TileTarget } from "./tile-terminals";
import { asAgent } from "@/shared/lib/unasked-focus";

/** How long a new terminal may take to start and get a home before it is given up; its tile then
 *  has the wait of any terminal opened into one (`onceTerminalShown`). */
const STARTED_WITHIN_MS = 10_000;

/**
 * Opens a new shell in `teamKey`'s tiles at `target`: a tab of `{cell}`, shown in front, or a new
 * tile `{beside, axis, side}` of one. Once the tile shows it, the change is one layout undo step
 * and keyboard focus goes to it (its tile). Resolves true then; false with the flag off, no tile
 * on screen, no active workspace to start the shell in, or a start or move that was refused (the
 * status line says why a move was).
 */
export function openNewShellInTile(
  teamKey: string,
  target: TileTarget,
  /** A shell that is restarting: its name, its folder and the workspace it ran in. */
  again?: { name?: string; cwd?: string; workspaceId?: string },
): Promise<boolean> {
  return openStartedInTile(
    teamKey,
    target,
    "a shell",
    async (workspaceId) => {
      const tab = { ...createTerminalTab(), ...(again?.name ? { name: again.name } : {}) };
      await useViewerStore
        .getState()
        .addTerminalTab(teamKey, tab, workspaceId, again?.cwd ? { cwd: again.cwd } : undefined);
      return tab.sessionId;
    },
    again?.workspaceId,
  );
}

/**
 * Launches the saved agent `agentKey` in `teamKey`'s active workspace, as the new terminal
 * chooser's agent pick does, and opens its terminal in the tiles at `target` the same way as
 * `openNewShellInTile`. False, launching nothing, with the flag off or no tile on screen; false
 * too when the launch fails.
 */
export function openNewAgentInTile(
  teamKey: string,
  target: TileTarget,
  agentKey: string,
): Promise<boolean> {
  return openStartedInTile(teamKey, target, "the agent", async (workspaceKey) => {
    const result = await launchAgentInWorkspace({ teamKey, workspaceKey, agent: agentKey });
    for (const warning of result.warnings ?? [])
      postStatusLine({ kind: "info", text: warning.message });
    return result.sessionId;
  });
}

/** The workspace of `teamKey` a new terminal starts in: the active one, else (when none is active
 *  or the active one is no longer open, as a group outside any workspace has) the first open one.
 *  Null when the team has no open workspace. */
function startingWorkspaceOf(teamKey: string, preferred?: string): string | null {
  const s = useViewerStore.getState();
  const open = s.workspaces[teamKey] ?? [];
  if (preferred && open.some((w) => w.id === preferred)) return preferred;
  const active = activeWorkspaceIdForTeam(teamKey, s.activeWorkspace, s.workspaces);
  return open.find((w) => w.id === active)?.id ?? open[0]?.id ?? null;
}

/** Starts a terminal with `start` in `teamKey`'s active workspace (it resolves the terminal's
 *  session), then opens it in the tiles at `target`, recorded once and focused once shown. Once
 *  started, a failure says so on the status line ("Couldn't open `what` in this tile"), so a
 *  press never does nothing visible. */
async function openStartedInTile(
  teamKey: string,
  target: TileTarget,
  what: string,
  start: (workspaceId: string) => Promise<string>,
  preferredWorkspace?: string,
): Promise<boolean> {
  if (!tileKeysOn() || !selectScopeTileRoot(useViewerStore.getState(), teamKey)) return false;
  const failed = () => {
    postStatusLine({ kind: "info", text: `Couldn't open ${what} in this tile` });
    return false;
  };
  const workspaceId = startingWorkspaceOf(teamKey, preferredWorkspace);
  if (!workspaceId) {
    // A press always says what it did: with no open workspace there is nowhere to start one.
    postStatusLine({
      kind: "info",
      text: `Couldn't open ${what} in this tile: this team has no open workspace to start it in`,
    });
    return false;
  }
  let session: string;
  try {
    session = await start(workspaceId);
  } catch (e) {
    logger.warn("tiles", `starting a terminal for a tile failed: ${getErrorMessage(e)}`);
    return failed();
  }
  const moved = await moveStartedIntoTile(teamKey, session, () => target);
  if (moved.status === "refused") {
    postStatusLine({ kind: "info", text: moved.reason });
    return false;
  }
  return moved.status === "shown" || failed();
}

/** What `moveStartedIntoTile` did: shown in tile `cell`, refused with a reason for the status
 *  line, or given up (it never got a home, or its tile never showed it). */
type StartedMove =
  | { status: "shown"; cell: string }
  | { status: "refused"; reason: string }
  | { status: "failed" };

/** Waits for the started terminal `session` to get a home, then opens it in the tiles at the
 *  target `targetOf` picks for its tile key, recorded once for layout undo as it opens; once its
 *  tile shows it, keyboard focus goes to it. */
async function moveStartedIntoTile(
  teamKey: string,
  session: string,
  targetOf: (key: string) => TileTarget | null,
  { focus = true, byAgent = false }: { focus?: boolean; byAgent?: boolean } = {},
): Promise<StartedMove> {
  const homed = await new Promise<boolean>((done) =>
    onceTiles(() => !!selectSessionHome(useViewerStore.getState(), session), done, {
      within: STARTED_WITHIN_MS,
    }),
  );
  if (!homed) return { status: "failed" };
  const before = tileLayoutOf(teamKey);
  // An agent's terminal is held by its agent's key when the session list names it, as a drag's is.
  const rows = useInboxSessionsStore.getState().sessions;
  const key = terminalTileKeyOf(session, rows);
  const ref = tileRefOfKey(key) ?? { kind: "shell", tabId: session };
  const target = targetOf(key);
  if (!target) return { status: "refused", reason: "Every tile is full." };
  // Added behind (a hidden or background launch): its tile keeps the tab it had in front.
  const frontBefore =
    !focus && "cell" in target
      ? tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), target.cell).active
      : null;
  const opened = openTerminalInTile(teamKey, ref, target, rows);
  if (opened.status === "refused") return opened;
  // The step is the open itself, recorded now: a change made while the terminal comes up is its
  // own step, never folded into this one.
  recordTileLayoutChange(teamKey, before);
  const into = "cell" in target ? target.cell : null;
  const shown = await new Promise<boolean>((done) =>
    onceTerminalShown(teamKey, opened.key, into, done),
  );
  if (!shown) return { status: "failed" };
  const cell = into ?? opened.key;
  // An agent's open moves focus only where the keyboard is free; the person's own ⌘D takes it.
  if (focus && byAgent) asAgent(() => focusTileCell(teamKey, cell));
  else if (focus) focusTileCell(teamKey, cell);
  else if (frontBefore && into)
    useTileCellTabs.getState().update(teamKey, (c) => openTab(c, into, frontBefore));
  return { status: "shown", cell };
}

/** Where an agent's `open_terminal_tab` landed with tiles on: a tab of tile `tile` (named
 *  `tileName`), or not placed, with why, left where it opened (its workspace's terminals). */
export type OpenedTerminalPlacement =
  | { placed: true; tile: string; tileName: string }
  | { placed: false; reason: string };

/**
 * An agent's `open_terminal_tab` with tiles on: the terminal `session` it just opened in one of
 * `teamKey`'s workspaces moves into the tiles as a tab of the focused tile, else the tile focused
 * last, else the first with room (as any open into the tiles picks, `tileForNewTab`), the way + New
 * tab's Terminal row puts a new shell in a tile. Not placed, and left where it opened, with the
 * flag off, no tile on screen, every tile full, or a move that was refused or never showed.
 */
export async function placeOpenedTerminalInTile(
  teamKey: string,
  session: string,
  { focus = true }: { focus?: boolean } = {},
): Promise<OpenedTerminalPlacement> {
  if (!tileKeysOn() || !selectScopeTileRoot(useViewerStore.getState(), teamKey))
    return { placed: false, reason: "no tile is on screen" };
  const moved = await moveStartedIntoTile(
    teamKey,
    session,
    (key) => {
      const cell = tileForNewTab(teamKey, key);
      return cell ? { cell } : null;
    },
    { focus, byAgent: true },
  );
  if (moved.status === "shown")
    return { placed: true, tile: moved.cell, tileName: tileNameOf(teamKey, moved.cell) };
  return {
    placed: false,
    reason: moved.status === "refused" ? moved.reason : "its tile did not show it in time",
  };
}

/**
 * ⌘D with tiles on: a new shell in a new tile right of the focused tile, focused, recorded once.
 * False, opening nothing, when the flag is off or no tile with tabs of its own is focused, so
 * today's split runs.
 */
export function splitFocusedTileWithShell(teamKey = getActiveTeamKey()): boolean {
  return newShellFromFocusedTile(teamKey, (cell) => ({ beside: cell, axis: "row", side: "after" }));
}

/**
 * ⌘T with tiles on: a new shell as the front tab of the focused tile when it holds an agent, so
 * a second ⌘T there, now over the shell, opens another. False, opening nothing, when the flag is
 * off, this window does not have focus (a satellite's ⌘T forwarded here, while this window's
 * focused tile is stale), or the focused tile holds no agent, so today's new terminal tab runs.
 */
export function newShellInFocusedAgentTile(teamKey = getActiveTeamKey()): boolean {
  if (!document.hasFocus()) return false;
  return newShellFromFocusedTile(teamKey, (cell) => {
    const { keys } = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell);
    return keys.some((key) => tileKindOf(key) === "agent") ? { cell } : null;
  });
}

/**
 * ⌘T with tiles on and no workspace focused: a new shell as the front tab of the focused tile,
 * as + New tab's Terminal row opens one; the status line says when it can't start. False, opening
 * nothing, with the flag off, this window without focus, or no tile with tabs of its own focused.
 */
export function newShellInFocusedTile(teamKey = getActiveTeamKey()): boolean {
  // A satellite's ⌘T forwarded here would act on this window's stale focused tile.
  if (!document.hasFocus()) return false;
  return newShellFromFocusedTile(teamKey, (cell) => ({ cell }));
}

/** Opens a new shell at `target` of the focused tile with tabs of its own. False, opening
 *  nothing, with the flag off, no such tile focused, or no target for it. */
function newShellFromFocusedTile(
  teamKey: string,
  target: (cell: string) => TileTarget | null,
): boolean {
  const cell = teamKey ? focusedTabTileOf(teamKey) : null;
  const to = cell ? target(cell) : null;
  if (!to) return false;
  void openNewShellInTile(teamKey, to);
  return true;
}
