// SPDX-License-Identifier: MIT
/**
 * The file area's own rows at the end of its ⋯: move it to the other side of main, put its width
 * back to the default 40%, and close it. They act on the area as a whole, so they come after the
 * shown tab's rows (`file-area-region.tsx`).
 */
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { closeFileArea, resetFileAreaWidth, setFileAreaSide } from "./file-area";

export function FileAreaMenuItems() {
  const side = useViewerStore((s) => s.fileArea.side);
  const other = side === "left" ? "right" : "left";
  return (
    <>
      <DropdownMenuItem
        data-testid="file-area-move-side"
        onSelect={() => setFileAreaSide(other)}
      >
        {`Move to the ${other}`}
      </DropdownMenuItem>
      <DropdownMenuItem data-testid="file-area-reset-width" onSelect={resetFileAreaWidth}>
        Reset width to 40%
      </DropdownMenuItem>
      <DropdownMenuItem data-testid="file-area-close" onSelect={() => void closeFileArea()}>
        Close file area
      </DropdownMenuItem>
    </>
  );
}
