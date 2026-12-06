// SPDX-License-Identifier: MIT
/**
 * The row a new file or folder is named in, and what opens it. A new file is on disk at once under
 * a free starting name; its tree row is drawn as a field with the base name selected. Enter, Tab
 * or clicking away keeps the name (renaming the file when it changed); Esc keeps the starting
 * name. A name that is taken or can't be used shows under the field and the field stays open: the
 * file is never overwritten.
 *
 * A new doc opens beside its row, in the file area, with Markdown in edit mode. A rename of a
 * doc that is open there closes its tab at the old path and opens it again at the new one, in
 * edit mode, so the tab always names a file that is there.
 */
import { create } from "zustand";

import { markContentPathChanged } from "@/shared/stores/file-refresh-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { remapItem } from "@/shared/windows/remap";
import { closeFileAreaTab } from "@/features/shell/file-area/file-area";
import { isTileFileDirty } from "@/features/viewer/lib/tile-dirty-guard";
import { isMarkdownFile } from "@/features/viewer/lib/tile-doc-file";
import { setTileFileEditing } from "@/features/viewer/lib/tile-file-edit";
import { fileTileKeyOf, tileKeysOn } from "@/features/viewer/lib/tile-key-actions";

import { renameContent } from "./structural-ops";
import { nameError, nameTakenError } from "./new-doc-names";
import { siblingNames } from "./new-doc-create";

export interface InlineRename {
  teamKey: string;
  /** The content repo the nav reads, to refresh it. */
  repoPath: string;
  /** The folder the new item is in. */
  dir: string;
  path: string;
  startName: string;
  isDir: boolean;
  /** Opens a file as a nav click does. */
  open: (path: string) => void;
  /** What the field holds: kept here, so a row drawn again (its list reread) keeps what was typed. */
  draft: string;
  error: string | null;
  busy: boolean;
}

export const useInlineRename = create<{ current: InlineRename | null }>(() => ({ current: null }));

const patch = (p: Partial<InlineRename>) =>
  useInlineRename.setState((s) => (s.current ? { current: { ...s.current, ...p } } : s));

/** Starts naming the new item at `path`. */
export function beginInlineRename(r: Omit<InlineRename, "draft" | "error" | "busy">): void {
  useInlineRename.setState({ current: { ...r, draft: r.startName, error: null, busy: false } });
}

/** Keeps what the field holds, and clears the error as the name changes. */
export function setInlineDraft(draft: string): void {
  patch({ draft, error: null });
}

/** Drops the name field, keeping the name the item has. */
export function endInlineRename(): void {
  useInlineRename.setState({ current: null });
}

/** Whether a body of the file at `path` is drawn. */
const isDrawn = (path: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-viewer-path]")].some(
    (el) => el.dataset.viewerPath === path,
  );

/**
 * Turns the file area's edit mode on for `key` once its body is drawn: a body that has only just
 * mounted drops its edit mode in its first cleanup (a development build mounts it twice), so the
 * mode is set a frame after the body shows. Tries for about a second.
 */
function enterEditWhenDrawn(key: string, path: string, frames = 60): void {
  requestAnimationFrame(() => {
    if (isDrawn(path)) setTileFileEditing(key, true, "area");
    else if (frames > 1) enterEditWhenDrawn(key, path, frames - 1);
  });
}

/**
 * Opens the new file `path` as a nav click does, in edit mode when it is Markdown and the tiles
 * are on. The file area's copy edits: that is where a nav open lands.
 */
export function openNewDoc(teamKey: string, path: string, open: (path: string) => void): void {
  open(path);
  if (!tileKeysOn() || !isMarkdownFile(path)) return;
  const key = fileTileKeyOf(teamKey, path);
  if (key) enterEditWhenDrawn(key, path);
}

/** Moves the keyboard into the open doc at `path`: its editor's caret, or its canvas. Tries for
 *  about a second, as the editor loads on demand, and takes the keyboard back for a moment if the
 *  doc's own opening moves it, unless the person has clicked or typed since. */
export function focusDocEditor(path: string, frames = 60): void {
  let moved = false;
  const stop = () => {
    moved = true;
  };
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("keydown", stop, true);
  const find = () => {
    const body = [...document.querySelectorAll<HTMLElement>("[data-viewer-path]")].find(
      (el) => el.dataset.viewerPath === path,
    );
    return body?.querySelector<HTMLElement>('.cm-content[contenteditable="true"], .excalidraw');
  };
  let settled = 0;
  const tick = (left: number) => {
    requestAnimationFrame(() => {
      const target = find();
      if (!moved && target && !target.contains(document.activeElement)) {
        target.focus();
        settled = 0;
      } else if (target) settled += 1;
      // Held for ten quiet frames, or out of time.
      if (moved || settled >= 10 || left <= 1) {
        document.removeEventListener("pointerdown", stop, true);
        document.removeEventListener("keydown", stop, true);
      } else tick(left - 1);
    });
  };
  tick(frames);
}

/** Keeps the name typed in the field: a rename when it changed. `how` says what ended the field. */
export async function commitInlineRename(value: string, how: "key" | "blur"): Promise<void> {
  const cur = useInlineRename.getState().current;
  if (!cur || cur.busy) return;
  const name = value.trim();
  const done = (path: string) => {
    endInlineRename();
    if (how === "key" && !cur.isDir) focusDocEditor(path);
  };
  if (name === cur.startName) return done(cur.path);
  // The folder as it is now: someone may have added the name since the row began.
  const fresh = await siblingNames(cur.dir);
  const error = nameError(name, fresh, cur.startName);
  if (error) return patch({ error });
  const oldKey = tileKeysOn() && !cur.isDir ? fileTileKeyOf(cur.teamKey, cur.path) : null;
  // The doc's unsaved text would save back to the old path once it moved.
  if (oldKey && isTileFileDirty(oldKey, "area"))
    return patch({ error: "Save or discard your changes first" });
  patch({ busy: true });
  const r = await renameContent(cur.path, name);
  if (!r.ok || !r.newPath) {
    const taken = !r.ok && /already exists/i.test(r.error);
    return patch({
      busy: false,
      error: taken ? nameTakenError(name) : `Couldn't rename: ${r.ok ? "no path" : r.error}`,
    });
  }
  const newPath = r.newPath;
  markContentPathChanged(cur.repoPath, newPath);
  void remapItem(cur.teamKey, cur.path, newPath);
  if (oldKey && useViewerStore.getState().fileArea.tabs.includes(oldKey)) {
    await closeFileAreaTab(oldKey);
    openNewDoc(cur.teamKey, newPath, cur.open);
  }
  done(newPath);
}
