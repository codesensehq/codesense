// SPDX-License-Identifier: MIT
import { useCallback } from "react";
import { toast } from "sonner";

import { revealSlot } from "@/features/shell/slots/reveal-slot";
import { basename } from "@/shared/lib/path";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { buildCsLinkToDoc, formatCsHref, type DocIdentity } from "../lib/note-links";

/** The Related menu's note actions for an open doc, shared by the viewer's Related chip and a
 *  file tab's Related ▸: open a note in the notes pane, and "New note about this", seeded with a
 *  link back to the doc. */
export function useDocNoteActions(docPath: string, docIdentity: DocIdentity) {
  const createNote = useViewerStore((s) => s.createNote);
  const setActiveNote = useViewerStore((s) => s.setActiveNote);

  const openNote = useCallback(
    (id: string) => {
      // Reveal the notes pane FIRST (setActiveNote alone won't open a closed
      // pane), then focus the note (SN-3 reveal seam + SN-2 rail auto-lands it).
      revealSlot("right-pane", { surface: "notes", intent: { noteId: id } });
      void setActiveNote(id);
    },
    [setActiveNote],
  );

  const newNote = useCallback(async () => {
    const docName = basename(docPath);
    const link = buildCsLinkToDoc(docIdentity);
    // Seed a body with a forward link back to this doc so the note is reachable
    // from the doc next time (via the backlink scan). If the identity can't build
    // a link (shouldn't happen for a resolvable doc), leave the body unset so the
    // note keeps its blank template rather than being clobbered with "".
    const body = link ? `[${docName}](${formatCsHref(link)})\n\n` : undefined;
    try {
      const id = await createNote(`Note about ${docName}`, body);
      revealSlot("right-pane", { surface: "notes", intent: { noteId: id } });
      // createNote already activated the new note; re-assert defensively in case a
      // concurrent switch superseded it (setActiveNote no-ops when already active).
      void setActiveNote(id);
    } catch {
      // createNote logs+rethrows on IO failure; surface it rather than leaving an
      // unhandled rejection.
      toast.error("Couldn't create the note");
    }
  }, [docPath, docIdentity, createNote, setActiveNote]);

  return { openNote, newNote };
}
