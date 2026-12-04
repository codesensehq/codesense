// SPDX-License-Identifier: MIT
/**
 * ⌘F and the edit request (⌘E, File ▸ Edit File, a dashboard's Edit source) for a team's view:
 * a focused file tile takes each first, finding or editing in its own file; otherwise the
 * viewer's own `find` and `edit` run, when the view passes them. Only the active team's keys
 * act (`isScopeActive`), as every viewer key does.
 */
import { useEffect, useRef } from "react";

import { isRowPopupFocused } from "@/shared/lib/focus-utils";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";
import { isScopeActive } from "@/shared/lib/warm-scopes";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { editFocusedFileTile, openFindInFocusedFileTile } from "../lib/tile-file-focus";

/** The viewer's own find and edit, for when no file tile is focused. */
export interface ViewerFindEdit {
  find(): void;
  edit(): void;
}

export function useTileFindEditKeys(teamKey: string, viewer?: ViewerFindEdit): void {
  const viewerRef = useRef(viewer);
  useEffect(() => {
    viewerRef.current = viewer;
  });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!isScopeActive(teamKey)) return;
      // A row popup of the Agents pane is not the viewer or a CLI tab: find does nothing there.
      if (!hasMod(e) || e.key !== "f" || isRowPopupFocused()) return;
      e.preventDefault();
      // A search-capable CM6 editor (the edit inset, marked `data-cm-search`) owns its ⌘F; the
      // read-only code viewer, with no search, still gets the viewer's.
      if ((document.activeElement as HTMLElement | null)?.closest?.("[data-cm-search]")) return;
      if (openFindInFocusedFileTile(teamKey)) return;
      viewerRef.current?.find();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [teamKey]);

  // The edit request is the store's (the registry can't reach the view). This team's request is
  // honored once per nonce; the ref starts at the current nonce, so a request from before the
  // mount never starts an edit. The nonce is global and only grows, so skipping another team's
  // request without recording it is safe.
  const editFileRequest = useViewerStore((s) => s.editFileRequest);
  const handledNonceRef = useRef(editFileRequest?.nonce ?? 0);
  useEffect(() => {
    if (!editFileRequest || editFileRequest.teamKey !== teamKey) return;
    if (editFileRequest.nonce === handledNonceRef.current) return;
    handledNonceRef.current = editFileRequest.nonce;
    if (editFocusedFileTile(teamKey)) return;
    viewerRef.current?.edit();
  }, [editFileRequest, teamKey]);
}
