// SPDX-License-Identifier: MIT
/**
 * A markdown file tab's controls in its tile's bar: Edit turns the tile's edit mode on; while it
 * edits, "Unsaved" shows while the text differs from the file and Done asks the editor to leave,
 * which confirms before it discards anything. An HTML file has no Edit.
 */
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { isMarkdownFile } from "../lib/tile-doc-file";
import { useDirtyTileFiles } from "../lib/tile-dirty-guard";
import {
  askTileEditDone,
  setTileFileEditing,
  useTileFileEditing,
  type FileCopy,
} from "../lib/tile-file-edit";

const TEXT_BUTTON =
  "flex h-6 items-center rounded px-1.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground";

export function FileTabControls({ tileKey, copy = "tiles" }: { tileKey: string; copy?: FileCopy }) {
  const editing = useTileFileEditing(tileKey, copy);
  const unsaved = useDirtyTileFiles(copy).has(tileKey);
  const ref = tileRefOfKey(tileKey);
  if (ref?.kind !== "file" || !isMarkdownFile(ref.path)) return null;
  if (!editing)
    return (
      <button
        type="button"
        className={TEXT_BUTTON}
        onClick={() => setTileFileEditing(tileKey, true, copy)}
      >
        Edit
      </button>
    );
  return (
    <>
      {unsaved && <span className="px-1 text-xs text-muted-foreground">Unsaved</span>}
      <button type="button" className={TEXT_BUTTON} onClick={() => askTileEditDone(tileKey, copy)}>
        Done
      </button>
    </>
  );
}
