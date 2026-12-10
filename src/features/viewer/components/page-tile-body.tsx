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
import { SETTINGS_VIRTUAL_PATH } from "@/features/settings/lib/open-settings-tab";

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
  if (!Page) return null;
  const page = <Page key={path} filePath={path} teamContentPath={teamContentPath} />;
  const sensitive = SENSITIVE_PAGES[path];
  // Settings (the interactive tier, permissions, credentials, terminal servers) and machines:
  // only the agent the person is chatting with may change them, through the engine's confirm
  // policy, and never a background agent.
  return sensitive ? (
    <div data-cs-confirm={sensitive} className="contents">
      {page}
    </div>
  ) : (
    page
  );
}

/** Pages whose every control is sensitive, by virtual path, with the marker's value. */
const SENSITIVE_PAGES: Record<string, string> = {
  [SETTINGS_VIRTUAL_PATH]: "settings",
  // `MACHINES_VIRTUAL_PATH`, spelled here: its module loads the whole Machines surface.
  "virtual://machines": "machines",
};
