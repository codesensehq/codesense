// SPDX-License-Identifier: MIT
/**
 * A file tile's tab as an item. A `doc:<org>:<team>/<path>` tab (a path in its team's content)
 * is the `tab` item of its absolute content path, keyed by the team whose tiles hold it
 * (`itemKeyOfTileTab`); `tileKeyOfItem` is the way back, to the tile key the tiles (and their
 * unsaved-edit guard) hold it by. Only a file in the holding team's own content maps: any other
 * tile tab has no item yet.
 */
import { dashboardRefOfKey } from "@/features/dashboard/lib/dashboard-ref";
import {
  dashboardPageTeam,
  resolveDashboardTileEntry,
} from "@/features/dashboard/lib/dashboard-tile";
import { paneListingCache, usePaneStore } from "@/features/shell/right-pane/panes/pane-store";
import { useTeamSurfaceStore } from "@/features/viewer/lib/team-surface-store";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { storyFilePathFromTree } from "@/shared/lib/pipeline-graph/resolve-story-file-path";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileKeyOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { itemKeyForTab, TAB_ITEM_KIND, type ItemKey } from "./item-key";

/** The content root of `teamKey`'s team, with its trailing `/`; null for an org not loaded. */
function contentRootOf(teamKey: string): string | null {
  const { orgSlug, teamName } = parseTeamKey(teamKey);
  const orgRoot = useOrgStore.getState().orgs.find((org) => org.slug === orgSlug)?.org_root;
  return teamName && orgRoot ? `${pathToTeamContentDirSync(orgRoot, teamName)}/` : null;
}

/** The item of the tile tab `tileKey` in `teamKey`'s tiles: a file of that team's content, by
 *  its absolute path. Null for any other tab, or before the team's org is loaded. */
export function itemKeyOfTileTab(teamKey: string, tileKey: string): ItemKey | null {
  const ref = tileRefOfKey(tileKey);
  if (ref?.kind !== "file") return null;
  const { orgSlug, teamName } = parseTeamKey(teamKey);
  if (ref.org !== orgSlug || ref.team !== teamName) return null;
  const root = contentRootOf(teamKey);
  return root === null ? null : itemKeyForTab(teamKey, { path: `${root}${ref.path}` });
}

/** The tile key `key` is held by in its team's tiles; null for an item no tile tab shows. */
export function tileKeyOfItem(key: ItemKey): string | null {
  if (key.kind !== TAB_ITEM_KIND) return null;
  const root = contentRootOf(key.team);
  if (root === null || !key.id.startsWith(root)) return null;
  const { orgSlug, teamName } = parseTeamKey(key.team);
  const tileKey = tileKeyOf({
    kind: "file",
    org: orgSlug,
    team: teamName ?? "",
    path: key.id.slice(root.length),
  });
  return tileRefOfKey(tileKey) ? tileKey : null;
}

/** The listed pane path of the dashboard tile `tileKey`, keyed by its page's team: the warm
 *  listing or the hub's current one. Null for a private or built-in page, or a team not listed
 *  yet. */
function dashboardTab(tileKey: string): ItemKey | null {
  const ref = dashboardRefOfKey(tileKey);
  const page = ref && dashboardPageTeam(ref, {});
  if (!ref || !page) return null;
  const teamKey = buildTeamKey(page.org, page.team);
  const pane = usePaneStore.getState();
  const listing =
    paneListingCache.get(teamKey)?.listing ?? (pane.teamKey === teamKey ? pane.listing : null);
  const entry = listing ? resolveDashboardTileEntry(listing, ref) : undefined;
  return entry ? itemKeyForTab(teamKey, { path: entry.path }) : null;
}

/** The story file of the story-page tile `storyId`, in the active team's scanned tree. */
function storyTab(storyId: string): ItemKey | null {
  const teamKey = getActiveTeamKey();
  const tree = teamKey ? useTeamSurfaceStore.getState().trees[teamKey] : null;
  const path = tree ? storyFilePathFromTree(tree, storyId) : null;
  return path ? itemKeyForTab(teamKey, { path }) : null;
}

/** The `tab` key of the frame tile `tileKey`'s content: a file, dashboard or story page. Null
 *  for any other tile, or before its team's content is read. */
export function tabItemOfTile(tileKey: string): ItemKey | null {
  const ref = tileRefOfKey(tileKey);
  switch (ref?.kind) {
    case "file":
      return itemKeyOfTileTab(buildTeamKey(ref.org, ref.team), tileKey);
    case "dashboard":
      return dashboardTab(tileKey);
    case "story":
      return storyTab(ref.storyId);
    default:
      return null;
  }
}
