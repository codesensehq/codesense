// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { RenderedMarkdown } from "@/features/git-sync/components/rendered-markdown";
import { ScratchSlotBody } from "@/features/shell/right-pane/builtin-panels";
import { ScratchNotePanel } from "@/features/viewer/components/scratch-note-panel";
import { closeKeyInTiles, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { useActiveWorkspaceContext } from "@/shared/hooks/use-active-workspace-context";
import { currentNotesScope } from "@/shared/lib/notes-scope";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import { readNote } from "@/tauri/commands";

import { beginNoteHandoff, isNoteTileShown, showNoteTile } from "../lib/note-tile-handoff";

/** The note a Notes tile's key names, or null for the one-for-every-note `notes:scratch` tile. */
export function noteIdOfTileKey(tileKey: string): string | null {
  const id = tileKey.startsWith("notes:") ? tileKey.slice("notes:".length) : "";
  return id && id !== "scratch" ? id : null;
}

/** A Notes tile. `notes:<id>` is that note's own tab; `notes:scratch` is the older tile that
 *  shows whichever note is active, kept until its key is migrated. */
export function NoteTileBody({ tileKey }: { tileKey: string }) {
  const id = noteIdOfTileKey(tileKey);
  return (
    // A column the tile's height: the note scrolls inside the tile instead of growing past it.
    <div className="flex h-full min-h-0 flex-col">
      {id === null ? <ScratchSlotBody panelId={`tile:${tileKey}`} /> : <NoteTile id={id} />}
    </div>
  );
}

/** One note's tab: its editor while it is the active note, else its file, read-only. */
function NoteTile({ id }: { id: string }) {
  const { teamKey } = useActiveWorkspaceContext();
  const activeNoteId = useViewerStore((s) => s.activeNoteId);
  const loaded = useViewerStore((s) => s.notesLoadedScope !== null);
  const exists = useViewerStore((s) => s.notes.some((n) => n.id === id));
  const editing = activeNoteId === id;

  useEffect(() => showNoteTile(id), [id]);

  // A note tab opened while no tile shows the active note is the one to edit.
  useEffect(() => {
    const active = useViewerStore.getState().activeNoteId;
    if (active !== id && (active === null || !isNoteTileShown(active)))
      void useViewerStore.getState().setActiveNote(id);
  }, [id]);

  // The editor moved to another note (from its list, a link, the switcher or a new note): that
  // note opens as its own tab, unless a tile already shows it.
  const was = useRef(activeNoteId);
  useEffect(() => {
    const before = was.current;
    was.current = activeNoteId;
    if (before !== id || activeNoteId === null || activeNoteId === id) return;
    if (!isNoteTileShown(activeNoteId)) openKeyInTiles(teamKey, noteKey(activeNoteId));
  }, [activeNoteId, id, teamKey]);

  // A note deleted elsewhere takes its tab with it: one seen in the loaded notes, then gone. A
  // note created a moment ago may not be listed yet, so not being listed alone closes nothing.
  const seen = useRef(false);
  useEffect(() => {
    if (!loaded) return;
    if (exists) {
      seen.current = true;
      return;
    }
    if (!seen.current) return;
    seen.current = false;
    closeKeyInTiles(teamKey, noteKey(id));
    toast("That note was deleted, so its tab closed.");
  }, [loaded, exists, id, teamKey]);

  return editing ? (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <ScratchNotePanel />
    </div>
  ) : (
    <NoteViewer id={id} />
  );
}

const noteKey = (id: string) => tileKeyOf({ kind: "notes", id });

/** A note that isn't the active one: its file as read-only Markdown. A click or focus makes it
 *  the active note, and the keys typed meanwhile land in its editor. */
function NoteViewer({ id }: { id: string }) {
  const title = useViewerStore((s) => s.notes.find((n) => n.id === id)?.title ?? "Note");
  // Each saved change moves one of these, so the viewer reads the file again.
  const changed = useViewerStore((s) => {
    const meta = s.notes.find((n) => n.id === id);
    return `${meta?.updatedAt ?? ""}:${meta?.headCommit ?? ""}:${s.noteSavedAt ?? ""}`;
  });
  const scope = useViewerStore((s) => s.notesLoadedScope);
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    readNote(scope ?? currentNotesScope(), id)
      .then((note) => live && setText(note.content))
      .catch(() => live && setText(null));
    return () => {
      live = false;
    };
  }, [id, scope, changed]);

  const edit = () => {
    beginNoteHandoff(id);
    void useViewerStore.getState().setActiveNote(id);
  };

  return (
    <div
      data-note-viewer={id}
      role="document"
      tabIndex={0}
      aria-label={`${title}, click to edit`}
      className="flex-1 min-h-0 overflow-auto px-6 py-4 cursor-text outline-none"
      onPointerDown={edit}
      onFocus={edit}
    >
      <h1 className="mb-3 text-lg font-semibold">{title}</h1>
      {text === null ? null : <RenderedMarkdown text={text} className="prose-sm" />}
    </div>
  );
}
