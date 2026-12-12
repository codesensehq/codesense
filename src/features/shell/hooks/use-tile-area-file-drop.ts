// SPDX-License-Identifier: MIT
/**
 * Files dropped from Finder onto the tiles open as tiles (`openPersonFile`), wherever they live
 * on disk. Tauri's drop event is window-wide, so this hit-tests the tiles' body layer and leaves a
 * drop on a terminal, a text field or a page frame to that surface's own drop handling.
 */
import { useEffect } from "react";

import { useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { openPersonFile } from "@/features/viewer/lib/open-person-file";
import { currentWebview } from "@/shared/lib/current-window";
import { dropPositionInRect, type DragPosition } from "@/shared/lib/drag-drop-hit-test";

/** Surfaces inside a tile that take a dropped file themselves. */
const OWN_DROP = ".xterm, textarea, input, [contenteditable='true'], iframe";

/** Whether a drop at `position` lands on the tiles and not on a surface with its own drop. */
export function dropLandsOnTiles(position: DragPosition, layer: HTMLElement | null): boolean {
  if (!layer || !dropPositionInRect(position, layer.getBoundingClientRect())) return false;
  const topmost = layer.ownerDocument.elementFromPoint(position.x, position.y);
  return topmost !== null && topmost.closest(OWN_DROP) === null;
}

/** Opens files dropped on the tiles. Mount once, in the main window. */
export function useTileAreaFileDrop(): void {
  useEffect(() => {
    const unlisten = currentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== "drop") return;
      if (!dropLandsOnTiles(event.payload.position, useRightBarDock.getState().layer)) return;
      for (const path of event.payload.paths) void openPersonFile(path);
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);
}
