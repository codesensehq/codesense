// SPDX-License-Identifier: MIT
import type { CommonViewerProps } from "@/shared/lib/viewer-file-type";

import { replaceDocsPage } from "./docs-page-nav";
import { openFileInTiles } from "./tile-key-actions";

/**
 * How a doc whose host gave it no opener (a doc a tile shows, a message's page) opens a link
 * to a file of `teamKey`: in its tiles with tiles on, as a preview unless asked for a new tab.
 * With tiles off, or for a link to an anchor, the click does nothing, as before.
 *
 * A docs page (`from`, its tile's scope and its path) linking to another docs page replaces
 * itself in its tab instead (`replaceDocsPage`), unless asked for a new tab.
 */
export function tileLinkNavigate(
  teamKey: string,
  from?: { scope: string; filePath: string },
): NonNullable<CommonViewerProps["onNavigate"]> {
  return (filePath, options) => {
    if (
      from &&
      !options?.openInNewTab &&
      replaceDocsPage(from.scope, teamKey, from.filePath, filePath, options?.hash)
    )
      return;
    if (options?.hash) return;
    openFileInTiles(teamKey, filePath, undefined, { preview: !options?.openInNewTab });
  };
}
