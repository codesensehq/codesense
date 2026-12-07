// SPDX-License-Identifier: MIT
/**
 * The save state a file tile's tab bar reads (`file-save-state.ts`), from what an editor knows of
 * its buffer: Edited, Saving…, Saved once an unsaved stretch ends, or the error in words; `readonly`
 * for a file the app will not open for editing. The text editors of a tile share it, so each
 * says the same thing in the bar.
 */
import { useEffect, useRef, useState } from "react";

import { setFileSaveState, type SaveState } from "@/shared/tiling/file-save-state";

export interface FrameSaveInput {
  /** The editor holds the file's text, so there is something to save. */
  editable: boolean;
  /** The file is one the app will not edit (too large, binary): the bar says Read only. */
  readOnly?: boolean;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
}

/** Reports the save state of the file at `path` to the tab bar while `on`, and idle when it leaves. */
export function useFrameSaveState(
  path: string,
  on: boolean,
  { editable, readOnly = false, dirty, saving, saveError }: FrameSaveInput,
): void {
  const [savedOnce, setSavedOnce] = useState(false);
  const unsaved = editable && (dirty || saving || !!saveError);
  const wasUnsaved = useRef(false);
  useEffect(() => {
    if (wasUnsaved.current && !unsaved) setSavedOnce(true);
    if (unsaved) setSavedOnce(false);
    wasUnsaved.current = unsaved;
  }, [unsaved]);
  const state: SaveState = readOnly
    ? { kind: "readonly" }
    : !editable
      ? { kind: "idle" }
      : saveError
        ? { kind: "error", message: saveError }
        : saving
          ? { kind: "saving" }
          : dirty
            ? { kind: "edited" }
            : savedOnce
              ? { kind: "saved" }
              : { kind: "idle" };
  useEffect(() => {
    if (on) setFileSaveState(path, state);
  });
  useEffect(() => {
    if (!on) return;
    return () => setFileSaveState(path, { kind: "idle" });
  }, [on, path]);
}
