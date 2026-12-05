// SPDX-License-Identifier: MIT
/**
 * The window column holding keyboard focus, for the top row's focus rule: the nav, main's
 * workspace, or the file area, read from the F6 stop focus is in (`focusedLandmarkStop`) and
 * followed as it moves. Focus in the title bar itself is the column whose cell holds it. Any other
 * stop (a slot, the pinned edge) marks no column.
 */
import { useEffect, useState } from "react";

import { focusedLandmarkStop, subscribeLandmarkFocus } from "@/shared/tiling/landmarks";

export type FocusedColumn = "nav" | "main" | "files";

/** The stops that are main's workspace: its header, tiles, dividers and strip. */
const MAIN_STOPS: readonly (string | null)[] = [
  "workspace-header",
  "tiles",
  "dividers",
  "strip",
  "cli",
];

/** The column focus is in now, or null. */
export function focusedColumn(): FocusedColumn | null {
  const stop = focusedLandmarkStop();
  if (stop === "nav") return "nav";
  if (stop === "file-area") return "files";
  if (MAIN_STOPS.includes(stop)) return "main";
  if (stop !== "title-bar") return null;
  const active = document.activeElement;
  if (active?.closest("[data-testid='title-bar-nav-cell']")) return "nav";
  if (active?.closest("[data-testid='title-bar-main-cell']")) return "main";
  return null;
}

export function useFocusedColumn(): FocusedColumn | null {
  const [column, setColumn] = useState<FocusedColumn | null>(focusedColumn);
  useEffect(() => {
    const read = () => setColumn(focusedColumn());
    read();
    return subscribeLandmarkFocus(read);
  }, []);
  return column;
}
