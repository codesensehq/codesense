// SPDX-License-Identifier: MIT
/**
 * A file tile's text editor, by tile key, for the app bar above it: the bar and the editor are
 * siblings in the tile, so the editor hands its handle here as it mounts and the bar reads it.
 * Window-local state, one entry per copy of the tile.
 */
import { useSyncExternalStore } from "react";

import type { CodeEditorHandle } from "@/shared/components/code-editor";

import type { FileCopy } from "./tile-file-edit";

const handles = new Map<string, CodeEditorHandle>();
const listeners = new Set<() => void>();
const idOf = (key: string, copy: FileCopy) => `${copy}|${key}`;

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Sets (or, with null, clears) the editor of the tile `key` of `copy`. */
export function setTileEditorHandle(
  key: string,
  copy: FileCopy,
  handle: CodeEditorHandle | null,
): void {
  const id = idOf(key, copy);
  if ((handles.get(id) ?? null) === handle) return;
  if (handle) handles.set(id, handle);
  else handles.delete(id);
  for (const listener of [...listeners]) listener();
}

/** The tile's editor while one is mounted and loaded. */
export function useTileEditorHandle(key: string, copy: FileCopy): CodeEditorHandle | null {
  return useSyncExternalStore(subscribe, () => handles.get(idOf(key, copy)) ?? null);
}

export function resetTileEditorHandlesForTests(): void {
  handles.clear();
}
