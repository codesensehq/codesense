// SPDX-License-Identifier: MIT
/**
 * Which copy of a file the body being drawn is: the file area's, or a workspace's tiles'. The
 * file area's host provides "area"; every other host draws the tiles, the default. A file's edit
 * mode, unsaved mark and view state are kept per copy (`tile-file-edit.ts`, `tile-dirty-guard.ts`).
 */
import { createContext, useContext } from "react";

import type { FileCopy } from "./tile-file-edit";

export const FileCopyContext = createContext<FileCopy>("tiles");

/** The copy of the file the calling body belongs to. */
export function useFileCopy(): FileCopy {
  return useContext(FileCopyContext);
}
