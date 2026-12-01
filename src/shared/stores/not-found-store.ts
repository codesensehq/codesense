// SPDX-License-Identifier: MIT
/**
 * The refs each group file holds whose file is gone, as the host last named them: a team file
 * moved or deleted by a change the app didn't see, such as a sync. The layout client sets a
 * file's rows from each head it reads; a tile asks for its own ref. Plain module state read
 * through React's external-store hook, so a row set re-renders only the tiles it names.
 */

import { useSyncExternalStore } from "react";

/** A ref whose file is gone: its place as `<team>/<path>` and, when there is exactly one file of
 *  the same name in that team, that file's path in the team. */
export interface NotFoundRow {
  ref: string;
  path: string;
  match?: string;
}

let byFile = new Map<string, readonly NotFoundRow[]>();
const listeners = new Set<() => void>();

/** Replaces what the file `fileKey` names as not found; rows equal to what it holds are a
 *  no-op. */
export function setNotFound(fileKey: string, rows: readonly NotFoundRow[] | undefined): void {
  const before = byFile.get(fileKey) ?? [];
  const after = rows ?? [];
  // A re-read that names the same rows changes nothing, so no tile re-renders.
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  if (after.length === 0) byFile.delete(fileKey);
  else byFile.set(fileKey, after);
  for (const listener of listeners) listener();
}

/** The row naming `ref` as not found, in any file, or undefined while it resolves. */
export function notFoundOf(ref: string): NotFoundRow | undefined {
  for (const rows of byFile.values()) {
    const row = rows.find((r) => r.ref === ref);
    if (row) return row;
  }
  return undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The row naming the tile `ref` as not found, kept current. */
export function useNotFound(ref: string): NotFoundRow | undefined {
  return useSyncExternalStore(subscribe, () => notFoundOf(ref));
}

/** Forgets every row, so a test starts clean. */
export function resetNotFoundForTests(): void {
  byFile = new Map();
  for (const listener of listeners) listener();
}
