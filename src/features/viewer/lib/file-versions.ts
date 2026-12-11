// SPDX-License-Identifier: MIT
/**
 * A version per file path that a write the viewer did not make itself bumps (an agent's
 * `sheet_write`, say): a viewer that loads bytes (sheet, Word, PDF) keys its load on it, so it
 * shows the file as it now is. Text files have their own outside-change path.
 */
import { create } from "zustand";

const useFileVersions = create<{ byPath: Readonly<Record<string, number>> }>(() => ({
  byPath: {},
}));

/** The file at `path` changed under its viewers. */
export function bumpFileVersion(path: string): void {
  useFileVersions.setState((s) => ({
    byPath: { ...s.byPath, [path]: (s.byPath[path] ?? 0) + 1 },
  }));
}

/** How many times the file at `path` changed under its viewers (0 at first). */
export function useFileVersion(path: string): number {
  return useFileVersions((s) => s.byPath[path] ?? 0);
}

/** The same, read once. */
export function fileVersionOf(path: string): number {
  return useFileVersions.getState().byPath[path] ?? 0;
}

/** Tests: no file changed. */
export function resetFileVersionsForTests(): void {
  useFileVersions.setState({ byPath: {} });
}
