// SPDX-License-Identifier: MIT
/**
 * The older Notes tile (`notes:scratch`) showed whichever note was active. Each note is its own
 * tab now (`notes:<id>`), so at every launch the org's group files have that key rewritten to the
 * note the tile showed: tile trees and closed entries, never a window's pins (the Notes button is
 * the app's, not one note's). It only rewrites references: no note file is read or written, and a
 * launch where nothing holds the old key writes nothing. It runs at every launch, not once, so a
 * `notes:scratch` opened since (the Notes button still opens one) follows at the next.
 */
import { readSharedUiState } from "@/features/dashboard/lib/shared-ui-state";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { logger } from "@/shared/lib/logger";
import { useViewerStore, whenTileLayoutsRestored } from "@/shared/stores/viewer-store";
import { notesTileFollow, type NoteMeta } from "@/tauri/commands";

/** Where the older tile recorded the note it showed (`ScratchPanelBody`'s slot state). */
const OLDER_TILE_STATE = JSON.stringify(["ui:right-pane", "all"]);

/** The note the older tile showed: the one it recorded, else the most recently changed. */
export function noteTheOlderTileShowed(notes: NoteMeta[], recorded: unknown): string | null {
  if (typeof recorded === "string" && notes.some((n) => n.id === recorded)) return recorded;
  let latest: NoteMeta | null = null;
  for (const note of notes) {
    const at = note.updatedAt ?? note.lastOpenedAt;
    if (latest === null || at > (latest.updatedAt ?? latest.lastOpenedAt)) latest = note;
  }
  return latest?.id ?? null;
}

/** Resolves once the store holds `org`'s notes. */
function whenNotesLoaded(org: string): Promise<void> {
  const loaded = () => useViewerStore.getState().notesLoadedScope?.orgSlug === org;
  if (loaded()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useViewerStore.subscribe(() => {
      if (!loaded()) return;
      stop();
      resolve();
    });
  });
}

/**
 * Rewrites the older Notes tile in `org`'s group files to the note it showed, once the launch's
 * tile layouts are restored and `org`'s notes are loaded. With no notes at all, a new empty note
 * is made for it. Returns how many groups were written; 0 with tiles off.
 */
export async function followOlderNotesTile(org: string): Promise<number> {
  if (!(await tilesEnabled())) return 0;
  await whenTileLayoutsRestored();
  await whenNotesLoaded(org);
  const recorded = await readSharedUiState(OLDER_TILE_STATE)
    .then((state) => state.noteId)
    .catch(() => undefined);
  const store = useViewerStore.getState();
  if (store.notesLoadedScope?.orgSlug !== org) return 0;
  const id = noteTheOlderTileShowed(store.notes, recorded) ?? (await store.createNote());
  if (!id) return 0;
  try {
    return await notesTileFollow(org, id);
  } catch (e) {
    logger.error("notes", `the older Notes tile didn't follow its note: ${e}`);
    return 0;
  }
}
