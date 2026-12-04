// SPDX-License-Identifier: MIT
import { useInstanceCount } from "@/shared/hooks/use-instance-count";
import {
  TiledTerminalReconcile,
  WorkspaceTileCloseRule,
  useTilesFlag,
} from "@/features/shell/components/tile-host-mount";
import { WorkspaceSlot } from "@/features/shell/slots/workspace-slot";
import { useLandmark } from "@/shared/tiling/landmarks";

import { useCliRepoPath } from "../hooks/use-cli-repo-path";
import { useWorkspaceCycleIntercept } from "../hooks/use-workspace-cycle-intercept";
import { CliTeam, useCliTeams } from "./cli-team";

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
 * every terminal body; each team keeps only its empty state and overlays, over the host, in the
 * foreground's chrome (`ForegroundChrome`), drawn by the primary area's `WorkspaceSlot`. That is
 * this one unless main's slot holds it (`primary` off): then this draws the bottom's own area.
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
  primary = true,
}: {
  teamKey: string | null;
  /** With tiles on, whether the tile host mounts here: while the section shows. */
  hostTiles?: boolean;
  /** With tiles on, whether its area draws the team's foreground. */
  primary?: boolean;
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
          <WorkspaceSlot
            area="bottom"
            primary={primary}
            landmark={primary ? "tiles" : "area:bottom"}
            teamKey={teamKey}
            shown={hostTiles}
          />
        </>
      ) : (
        teams.map((tk) => <CliTeam key={tk} teamKey={tk} active={tk === teamKey} />)
      )}
    </div>
  );
}
