// SPDX-License-Identifier: MIT
/**
 * Where Notes is, for the right edge's Notes button: not open, open in a tile that is not the
 * focused one, or the tab its focused tile shows. Notes is one tile key, so it is open in at most
 * one tile of a team, in any of its scopes (the foreground, or a slot area's own tree).
 */
import { teamOfScope } from "@/features/viewer/lib/tile-scope";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { selectScopeTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { areaShowing, useSlotAreas } from "../slots/slot-areas";

import { NOTES_KEY, type NotesState } from "./pinned-edge-store";

/** The scope and cell of `teamKey`'s tiles that hold Notes and whether the cell shows it, as
 *  `scope\tcell\tshown` (the first scope that holds it), or "" when none does. A string, so a change elsewhere in the
 *  tiles re-renders nothing. */
function notesCell(teamKey: string): string {
  const s = useViewerStore.getState();
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const scopes = [
    teamKey,
    ...Object.keys(s.workspaceTileLayout).filter((id) => teamOfScope(id) === teamKey),
  ];
  for (const scope of scopes) {
    for (const cell of leafWorkspaceIds(selectScopeTileRoot(s, scope))) {
      const tabs = cells.get(cell);
      if (tabs === undefined ? cell === NOTES_KEY : tabs.keys.includes(NOTES_KEY))
        return `${scope}\t${cell}\t${tabs === undefined || tabs.active === NOTES_KEY ? "1" : ""}`;
    }
  }
  return "";
}

/** Where Notes is among `teamKey`'s tiles: "closed", "elsewhere" (open, but not the tab the
 *  focused tile shows) or "focused". */
export function useNotesState(teamKey: string): NotesState {
  // A layout change re-renders this, and the cells' own change re-reads it: each selector yields a
  // string, so nothing else in either store does.
  useViewerStore(() => notesCell(teamKey));
  const held = useTileCellTabs(() => notesCell(teamKey));
  const [scope = "", cell = "", shown = ""] = held.split("\t");
  // The tile is focused when its scope's focused cell is it, and its area holds focus: the primary
  // area (no area shows its scope) when no other does.
  const tileFocused = useTileFocus((s) => cell !== "" && s.byTeam[scope]?.focused === cell);
  const areaFocused = useSlotAreas((s) => (areaShowing(s, scope) ?? null) === s.focused);
  if (cell === "") return "closed";
  return tileFocused && areaFocused && shown !== "" ? "focused" : "elsewhere";
}
