// SPDX-License-Identifier: MIT
import { CODESENSE_DOCS_SLUG } from "@/shared/lib/codesense-docs";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { teamKeyHasTeam } from "@/shared/lib/team-key";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { fileTileKeyOf, isKeyInTiles, openFileInTiles, openKeyInTiles } from "./tile-key-actions";
import { pageHistoryState, pushPageHistory, stepPageHistory } from "./tile-page-history";

/** Whether `path` is a page of the docs repo, which `teamKey` is the team of. */
function isDocsPage(teamKey: string, path: string): boolean {
  if (parseTeamKey(teamKey).orgSlug !== CODESENSE_DOCS_SLUG) return false;
  const root = useOrgStore
    .getState()
    .orgs.find((org) => org.slug === CODESENSE_DOCS_SLUG)?.org_root;
  return !!root && path.startsWith(`${root}/`);
}

/** `openFileInTiles` of docs page `to` in scope `scope`'s tiles, in place of the tab holding `from`. */
function replaceWith(scope: string, teamKey: string, from: string, to: string): string | null {
  const was = fileTileKeyOf(teamKey, from);
  const now = fileTileKeyOf(teamKey, to);
  if (!was || !now || was === now) return null;
  if (!openFileInTiles(scope, to, undefined, { keyTeam: teamKey, replace: was })) return null;
  // A page already open in another tab only focuses it: nothing was replaced.
  return isKeyInTiles(scope, was) ? null : now;
}

/**
 * A link on docs page `from` to docs page `to`: the tab shows `to` in place of `from` and notes
 * the step in its history, and the anchor, when the link has one, scrolls the new page. False
 * when either is not a docs page or the tab could not be replaced, so the link opens as any
 * other.
 */
export function replaceDocsPage(
  scope: string,
  teamKey: string,
  from: string,
  to: string,
  hash?: string,
): boolean {
  if (!isDocsPage(teamKey, from) || !isDocsPage(teamKey, to)) return false;
  const key = replaceWith(scope, teamKey, from, to);
  if (!key) return false;
  pushPageHistory(key, from, to);
  if (hash) useViewerStore.getState().requestFileHash(scope, to, hash);
  return true;
}

/** Steps the docs tab showing `from` by `delta` (-1 back, 1 forward) through its history. */
export function stepDocsPage(scope: string, teamKey: string, from: string, delta: -1 | 1): boolean {
  const key = fileTileKeyOf(teamKey, from);
  const to = key && isDocsPage(teamKey, from) ? stepPageHistory(key, delta) : null;
  if (!to) return false;
  if (replaceWith(scope, teamKey, from, to)) return true;
  stepPageHistory(key!, delta === 1 ? -1 : 1);
  return false;
}

/** What a docs page's ‹ › show: null unless `filePath` is a docs page open as a tab of scope
 *  `scope`'s tiles, so a page shown anywhere else draws no ‹ ›. */
export function docsPageHistory(
  scope: string,
  teamKey: string,
  filePath: string,
): { canBack: boolean; canForward: boolean } | null {
  const key = isDocsPage(teamKey, filePath) ? fileTileKeyOf(teamKey, filePath) : null;
  return key && isKeyInTiles(scope, key) ? pageHistoryState(key) : null;
}

/**
 * Opens the docs as a file tab of scope `scope`'s tiles: the docs tab already open, wherever its
 * page has gone (the tab's key changes with each page, so it is found by the docs team's prefix),
 * else `readme` keyed by `docsTeamKey`. False when there are no tiles to open in, so the caller
 * opens the docs another way.
 */
export function openDocsTab(scope: string, docsTeamKey: string, readme: string): boolean {
  if (!teamKeyHasTeam(scope)) return false;
  const prefix = `doc:${docsTeamKey}/`;
  const open = [...(useTileCellTabs.getState().byTeam[scope]?.values() ?? [])]
    .flatMap((tabs) => tabs.keys)
    .find((key) => key.startsWith(prefix));
  return open
    ? openKeyInTiles(scope, open)
    : openFileInTiles(scope, readme, undefined, { keyTeam: docsTeamKey });
}
