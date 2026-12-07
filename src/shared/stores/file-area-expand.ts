// SPDX-License-Identifier: MIT
/**
 * Whether the file area is expanded: it fills main's row, hiding the workspace beside it as it
 * already does with no workspace open. Window-local and not saved, like a tile's expand
 * (`tile-expand.ts`); the area's region restores it when it stops drawing.
 */
import { create } from "zustand";

interface FileAreaExpandState {
  expanded: boolean;
  set(expanded: boolean): void;
}

export const useFileAreaExpand = create<FileAreaExpandState>((set) => ({
  expanded: false,
  set: (expanded) => set((s) => (s.expanded === expanded ? s : { expanded })),
}));
