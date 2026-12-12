// SPDX-License-Identifier: MIT
/**
 * Where a tile key is, for the right edge's Notes and Inbox buttons: not open, open in a tile that
 * is not the focused one, or the tab its focused tile shows. Each is one tile key, so it is open
 * in at most one tile of a team, in any of its scopes (the foreground, or a slot area's own tree).
 */
import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { noteTileKey, noteToShowIn } from "@/features/notes/lib/open-note";
import { teamOfScope } from "@/features/viewer/lib/tile-scope";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { selectScopeTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { areaShowing, useSlotAreas } from "../slots/slot-areas";

import { NOTES_KEY, type RailState } from "./pinned-edge-store";

/** The scope and cell of `teamKey`'s tiles that hold `key` and whether the cell shows it, as
 *  `scope\tcell\tshown` (the first scope that holds it), or "" when none does. A string, so a change elsewhere in the
 *  tiles re-renders nothing. */
function keyCell(teamKey: string, key: string): string {
  const s = useViewerStore.getState();
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const scopes = [
    teamKey,
    ...Object.keys(s.workspaceTileLayout).filter((id) => teamOfScope(id) === teamKey),
  ];
  for (const scope of scopes) {
    for (const cell of leafWorkspaceIds(selectScopeTileRoot(s, scope))) {
      const tabs = cells.get(cell);
      if (tabs === undefined ? cell === key : tabs.keys.includes(key))
        return `${scope}\t${cell}\t${tabs === undefined || tabs.active === key ? "1" : ""}`;
    }
  }
  return "";
}

/** Where `key` is among `teamKey`'s tiles: "closed", "elsewhere" (open, but not the tab the
 *  focused tile shows) or "focused". */
export function useKeyState(teamKey: string, key: string): RailState {
  // A layout change re-renders this, and the cells' own change re-reads it: each selector yields a
  // string, so nothing else in either store does.
  useViewerStore(() => keyCell(teamKey, key));
  const held = useTileCellTabs(() => keyCell(teamKey, key));
  const [scope = "", cell = "", shown = ""] = held.split("\t");
  // The tile is focused when its scope's focused cell is it, and its area holds focus: the primary
  // area (no area shows its scope) when no other does.
  const tileFocused = useTileFocus((s) => cell !== "" && s.byTeam[scope]?.focused === cell);
  const areaFocused = useSlotAreas((s) => (areaShowing(s, scope) ?? null) === s.focused);
  if (cell === "") return "closed";
  return tileFocused && areaFocused && shown !== "" ? "focused" : "elsewhere";
}

/** Where Notes is among `teamKey`'s tiles: the tab of the note the button would show, else the
 *  Notes app's own key. */
export function useNotesState(teamKey: string): RailState {
  const key = useViewerStore((s) => {
    const id = noteToShowIn(s.notes, s.activeNoteId);
    return id === null ? NOTES_KEY : noteTileKey(id);
  });
  return useKeyState(teamKey, key);
}

/** Where the Foreman workspace is: "closed" while no area shows it, "elsewhere" while one does but
 *  the window's focus is in another, "focused" while the area showing it holds focus. The
 *  foreground (the primary area) shows it when a team's active workspace is it. */
export function useForemanState(): RailState {
  const scope = useViewerStore((s) => {
    for (const [team, list] of Object.entries(s.workspaces)) {
      const ws = list.find((w) => w.id === FOREMAN_WORKSPACE_ID);
      if (ws) return workspaceKey(team, ws);
    }
    return null;
  });
  const foreground = useViewerStore((s) =>
    Object.values(s.activeWorkspace ?? {}).includes(FOREMAN_WORKSPACE_ID),
  );
  // "" is the primary area, which no binding names.
  const area = useSlotAreas((s) => (scope === null ? null : (areaShowing(s, scope) ?? "")));
  const focused = useSlotAreas((s) => s.focused ?? "");
  const shownIn = area === null ? null : area !== "" ? area : foreground ? "" : null;
  if (shownIn === null) return "closed";
  return shownIn === focused ? "focused" : "elsewhere";
}
