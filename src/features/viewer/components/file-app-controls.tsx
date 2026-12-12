// SPDX-License-Identifier: MIT
/**
 * A file app's part of its tile's tab bar, in the order the frame sets: the mode switch (only for a
 * type with `modes`), then the save state, then the bar's own ⋯ – □ ×. The save state is quiet
 * text: Edited (with a dot), Saving…, Saved (which fades after 2 s), the error in words when a
 * save failed, or a Read only chip for a type that doesn't save and for a file the app won't edit
 * (binary, too large). A file that is shown and unchanged says nothing.
 */
import { useEffect, useState } from "react";

import { fileAppOf, type FileAppSpec } from "@/shared/tiling/file-app";
import { useFileSaveState } from "@/shared/tiling/file-save-state";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { useTileDocFile } from "../lib/tile-doc-file";
import { FileModeSwitch } from "./file-mode-switch";

/** How long "Saved" stays before it fades. */
export const SAVED_FADE_MS = 2000;

const TEXT =
  "flex h-6 flex-shrink-0 items-center gap-1 whitespace-nowrap px-1 text-xs text-muted-foreground";

export function FileAppControls({ tileKey }: { tileKey: string }) {
  const ref = tileRefOfKey(tileKey);
  // The save state is keyed by the file's own path, which the editor and the canvas report by.
  const file = useTileDocFile(tileKey);
  if ((ref?.kind !== "file" && ref?.kind !== "path") || !file) return null;
  const spec = fileAppOf(file.filePath);
  // A file outside the team's content is a file app only as code; its other types draw in the viewer.
  if (!spec || (ref.kind === "path" && spec.id !== "code")) return null;
  return (
    <>
      {spec.modes && <FileModeSwitch tileKey={tileKey} modes={spec.modes} />}
      {spec.save === "auto" ? <SaveState path={file.filePath} spec={spec} /> : <ReadOnlyChip />}
    </>
  );
}

function ReadOnlyChip() {
  return (
    <span
      data-testid="file-save-state"
      data-state="read-only"
      className="mr-0.5 flex h-5 items-center rounded border border-border px-1.5 text-[0.7rem] text-muted-foreground"
    >
      Read only
    </span>
  );
}

function SaveState({ path }: { path: string; spec: FileAppSpec }) {
  const state = useFileSaveState(path);
  const saved = state.kind === "saved";
  const [faded, setFaded] = useState(false);
  useEffect(() => {
    setFaded(false);
    if (!saved) return;
    const t = setTimeout(() => setFaded(true), SAVED_FADE_MS);
    return () => clearTimeout(t);
  }, [saved]);
  if (state.kind === "idle" || (saved && faded)) return null;
  if (state.kind === "readonly") return <ReadOnlyChip />;
  switch (state.kind) {
    case "edited":
      return (
        <span data-testid="file-save-state" data-state="edited" role="status" className={TEXT}>
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          Edited
        </span>
      );
    case "saving":
      return (
        <span data-testid="file-save-state" data-state="saving" role="status" className={TEXT}>
          Saving…
        </span>
      );
    case "saved":
      return (
        <span data-testid="file-save-state" data-state="saved" role="status" className={TEXT}>
          Saved
        </span>
      );
    case "error":
      return (
        <span
          data-testid="file-save-state"
          data-state="error"
          role="alert"
          title={state.message}
          aria-label={`Couldn’t save: ${state.message}`}
          className={`${TEXT} text-destructive`}
        >
          Couldn’t save
        </span>
      );
  }
}
