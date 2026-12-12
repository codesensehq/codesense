// SPDX-License-Identifier: MIT
/**
 * Opening Notes means opening a note: each note is its own tab (`notes:<id>`) in the Notes app.
 * Every way in (the new-tab menu's Notes row, the right edge's Notes button, Open notes, the
 * switcher, a heading jump, New Note) goes through here, so none opens the older tile that
 * showed whichever note was active.
 */
import { openKeyAsNewTile, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import type { TileScopeId } from "@/features/viewer/lib/tile-scope";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import type { NoteMeta } from "@/tauri/commands";
import { deferOrigin } from "@/shared/lib/unasked-focus";

/** A note's own tab. */
export const noteTileKey = (id: string) => tileKeyOf({ kind: "notes", id });

/** The most recently changed of `notes` (its body, else its opening), or null. */
function mostRecentlyChanged(notes: NoteMeta[]): string | null {
  let latest: NoteMeta | null = null;
  for (const note of notes) {
    const at = note.updatedAt ?? note.lastOpenedAt;
    if (latest === null || at > (latest.updatedAt ?? latest.lastOpenedAt)) latest = note;
  }
  return latest?.id ?? null;
}

/** The note an open names when it names none, among `notes`: the active note, else the most
 *  recently changed. Pure, for a store selector. */
export function noteToShowIn(notes: NoteMeta[], activeNoteId: string | null): string | null {
  if (activeNoteId !== null && notes.some((n) => n.id === activeNoteId)) return activeNoteId;
  return mostRecentlyChanged(notes);
}

/** The note an open names when it names none, now. */
export function noteToShow(): string | null {
  const { notes, activeNoteId } = useViewerStore.getState();
  return noteToShowIn(notes, activeNoteId);
}

export type OpenNote = {
  /** The note to open; one that doesn't exist (or none) opens the note `noteToShow` names. */
  id?: string;
  /** A heading to jump to once it shows. */
  heading?: string;
  /** In a new tile of its own, beside the focused one, rather than as a tab of the focused one. */
  newTile?: boolean;
};

/**
 * Opens a note as its own tab in `scope`, as the note being edited: `id`, else the note
 * `noteToShow` names, else a new empty note when there are none. Resolves to its tile key, or
 * null when no note could be made.
 */
export async function openNoteTile(
  scope: TileScopeId,
  open: OpenNote = {},
): Promise<string | null> {
  const asOpener = deferOrigin();
  const store = useViewerStore.getState();
  const named = open.id !== undefined && store.notes.some((n) => n.id === open.id) ? open.id : null;
  const id = named ?? noteToShow() ?? (await store.createNote());
  if (!id) return null;
  await useViewerStore.getState().setActiveNote(id);
  const key = noteTileKey(id);
  asOpener(() => {
    if (!(open.newTile && openKeyAsNewTile(scope, key))) openKeyInTiles(scope, key);
  });
  if (open.heading !== undefined) useViewerStore.getState().requestHeadingJump(open.heading);
  return key;
}

/** New Note: a new empty note, opened as a new tab of `scope`'s focused tile. */
export async function openNewNote(scope: TileScopeId): Promise<string | null> {
  const id = await useViewerStore.getState().createNote();
  if (!id) return null;
  const key = noteTileKey(id);
  openKeyInTiles(scope, key);
  return key;
}
