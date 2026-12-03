// SPDX-License-Identifier: MIT
import type { CommonViewerProps } from "@/shared/lib/viewer-file-type";

import { openFileInTiles } from "./tile-key-actions";

/**
 * How a doc whose host gave it no opener (a doc a tile shows, a message's page) opens a link
 * to a file of `teamKey`: in its tiles with tiles on, as a preview unless asked for a new tab.
 * With tiles off, or for a link to an anchor, the click does nothing, as before.
 */
export function tileLinkNavigate(teamKey: string): NonNullable<CommonViewerProps["onNavigate"]> {
  return (filePath, options) => {
    if (options?.hash) return;
    openFileInTiles(teamKey, filePath, undefined, { preview: !options?.openInNewTab });
  };
}
