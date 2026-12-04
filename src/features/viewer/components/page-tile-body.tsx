// SPDX-License-Identifier: MIT
/**
 * A page as a tile's body: the surface registered at its virtual path, the same one the viewer
 * and `NoTeamTabHost` draw as a tab. Its team's content is the team on screen when the body first
 * mounted (its `place`).
 */
import type { ReactElement } from "react";

import { dashboardPublishingFallback } from "@/features/dashboard-publishing/dashboards-virtual-tab";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { resolveVirtualTab } from "@/shared/lib/virtual-viewer-registry";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import type { TilePlace } from "@/features/shell/components/tile-body-kinds";

export function PageTileBody({
  tileKey,
  place,
}: {
  tileKey: string;
  context: TileBodyContext;
  /** The org root and team on screen when the body first mounted. */
  place: TilePlace;
}) {
  const ref = tileRefOfKey(tileKey);
  if (ref?.kind !== "page") return null;
  const team = place.team?.team;
  return (
    renderPage(ref.path, team ? pathToTeamContentDirSync(place.orgRoot, team) : "") ?? (
      <div
        role="status"
        className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
      >
        This page isn't available.
      </div>
    )
  );
}

/** The surface registered at `path`, as `NoTeamTabHost` renders it, or null when none is. */
function renderPage(path: string, teamContentPath: string): ReactElement | null {
  const Page = resolveVirtualTab(path) ?? dashboardPublishingFallback(path);
  return Page ? <Page key={path} filePath={path} teamContentPath={teamContentPath} /> : null;
}
