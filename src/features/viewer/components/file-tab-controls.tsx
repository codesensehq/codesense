// SPDX-License-Identifier: MIT
/**
 * A markdown file tab's controls in its tile's bar: Edit turns the tile's edit mode on; while it
 * edits, "Unsaved" shows while the text differs from the file and Done asks the editor to leave,
 * which confirms before it discards anything. An HTML file has no Edit.
 */
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { useDirtyTileFiles } from "../lib/tile-dirty-guard";
import { askTileEditDone, setTileFileEditing, useTileFileEditing } from "../lib/tile-file-edit";

/** The files a tile edits: markdown, as the host's markdown body draws them. */
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

const TEXT_BUTTON =
  "flex h-6 items-center rounded px-1.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground";

export function FileTabControls({ tileKey }: { tileKey: string }) {
  const editing = useTileFileEditing(tileKey);
  const unsaved = useDirtyTileFiles().has(tileKey);
  const ref = tileRefOfKey(tileKey);
  if (ref?.kind !== "file" || !isMarkdown(ref.path)) return null;
  if (!editing)
    return (
      <button
        type="button"
        className={TEXT_BUTTON}
        onClick={() => setTileFileEditing(tileKey, true)}
      >
        Edit
      </button>
    );
  return (
    <>
      {unsaved && <span className="px-1 text-xs text-muted-foreground">Unsaved</span>}
      <button type="button" className={TEXT_BUTTON} onClick={() => askTileEditDone(tileKey)}>
        Done
      </button>
    </>
  );
}
