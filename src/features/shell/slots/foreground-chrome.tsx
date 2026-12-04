// SPDX-License-Identifier: MIT
import type { ReactNode } from "react";

import { CliTeam, useCliTeams } from "@/features/viewer/components/cli-team";
import { StoryWorkspaceHeader } from "@/features/viewer/components/workspace-header";

/**
 * The team foreground's chrome around the primary area's tile host (`children`): a story
 * workspace's header, an F6 stop before the tiles, then the host with each warm team's empty
 * state and overlays layered over it (the epic repos, the opening workspace, an opened run's
 * output), so the PTYs underneath survive. Each warm team keeps its own wrapper, hidden while
 * another team is active, so a team switch remounts none of them.
 *
 * The hosted teams are keyed by team by design: the foreground is the team's.
 *
 * With `shown` off (the place is hidden) it draws no header and no host, and keeps the teams'
 * wrappers. With `column`, it is its own column, so the header heads the tiles whatever row the
 * area draws in (main's, beside the nav).
 */
export function ForegroundChrome({
  teamKey,
  shown,
  column = false,
  children,
}: {
  teamKey: string | null;
  shown: boolean;
  column?: boolean;
  children: ReactNode;
}) {
  const teams = useCliTeams(teamKey);
  const chrome = (
    <>
      {shown && <StoryWorkspaceHeader teamKey={teamKey} />}
      <div className="relative flex flex-col flex-1 min-h-0">
        {shown && children}
        {teams.map((tk) => (
          <CliTeam key={tk} teamKey={tk} active={tk === teamKey} hosted />
        ))}
      </div>
    </>
  );
  return column ? <div className="flex min-h-0 min-w-0 flex-1 flex-col">{chrome}</div> : chrome;
}
