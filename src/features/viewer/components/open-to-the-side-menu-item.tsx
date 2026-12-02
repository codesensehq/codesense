// SPDX-License-Identifier: MIT
import { Columns2 } from "lucide-react";

import { fileTileKeyOf, tileKeysOn } from "@/features/viewer/lib/tile-key-actions";
import { openToTheSide } from "@/features/viewer/lib/tile-menu-moves";
import { PositionedMenuItem } from "@/shared/components/positioned-context-menu";

/**
 * The left nav's file menu's Open to the Side, as ⌥⌘\ does on the selected file: `path` in a
 * new tile right of the focused one, or focused where it is when it is open already. Renders
 * nothing with the tiles flag off or for a file that opens no tile.
 */
export function OpenToTheSideMenuItem({
  teamKey,
  path,
  onClose,
}: {
  teamKey: string;
  path: string;
  onClose: () => void;
}) {
  const key = tileKeysOn() ? fileTileKeyOf(teamKey, path) : null;
  if (key === null) return null;
  return (
    <PositionedMenuItem
      className="flex items-center gap-2"
      onClick={() => {
        onClose();
        openToTheSide(teamKey, key);
      }}
    >
      <Columns2 size={14} className="flex-shrink-0" aria-hidden="true" />
      Open to the Side
    </PositionedMenuItem>
  );
}
