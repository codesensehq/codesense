// SPDX-License-Identifier: MIT
/**
 * The window's slot areas: each place that shows a workspace registers here while it is mounted,
 * by its id, whether it is the window's primary area, and its F6 stop. The primary area draws the
 * team's foreground tiles; any other area draws the workspace bound to it, or its empty state. Two
 * areas drawing the foreground would draw it twice, so a window holds one primary area.
 *
 * Nothing here names an area: every id comes from the place that registers it.
 */
import { create } from "zustand";

import type { AreaStop } from "@/shared/tiling/landmarks";
import type { TileScopeId } from "@/features/viewer/lib/tile-scope";

/** A registered area: exactly these fields. */
export interface SlotArea {
  id: string;
  /** Whether it draws the team's foreground: the window's `main` region and `tiles` stop. */
  primary: boolean;
  /** Its F6 stop: `tiles` for the primary area, its own `area:‹id›` stop otherwise. */
  landmark: "tiles" | AreaStop;
}

interface SlotAreasState {
  areas: readonly SlotArea[];
  /** The workspace each area shows, by area id: a workspace key. Nothing binds one yet. */
  bindings: Record<string, TileScopeId>;
}

export const useSlotAreas = create<SlotAreasState>(() => ({ areas: [], bindings: {} }));

/** An area's F6 stop, which its id and whether it is primary decide: no two areas share one. */
export function areaLandmark(id: string, primary: boolean): SlotArea["landmark"] {
  return primary ? "tiles" : `area:${id}`;
}

/**
 * Registers the area `id` until the returned unregister is called; its stop is derived
 * (`areaLandmark`). A second area with the same id, or a second primary area, is a programming
 * error and throws.
 */
export function registerSlotArea({ id, primary }: Omit<SlotArea, "landmark">): () => void {
  const { areas } = useSlotAreas.getState();
  if (areas.some((a) => a.id === id)) throw new Error(`slot area ${id} is already registered`);
  const first = areas.find((a) => a.primary);
  if (primary && first) throw new Error(`slot area ${id}: ${first.id} is already the primary area`);
  const area: SlotArea = { id, primary, landmark: areaLandmark(id, primary) };
  useSlotAreas.setState((s) => ({ areas: [...s.areas, area] }));
  return () => useSlotAreas.setState((s) => ({ areas: s.areas.filter((a) => a !== area) }));
}

/** The areas registered now, in registration order. */
export function slotAreas(): readonly SlotArea[] {
  return useSlotAreas.getState().areas;
}

/** Whether area `id` has a workspace to show: its scope once it registers; before that (its
 *  host still mounting, or not mounted at all), whether there is a team. */
export function areaShows(state: SlotAreasState, id: string, teamKey: string | null): boolean {
  if (!state.areas.some((a) => a.id === id)) return teamKey !== null;
  return areaScope(state, id, teamKey) !== null;
}

/** The scope area `id` draws: the team's (`teamKey`) for the primary area, the bound workspace's
 *  for a bound one, else null (it shows its empty state). */
export function areaScope(
  state: SlotAreasState,
  id: string,
  teamKey: string | null,
): TileScopeId | null {
  const area = state.areas.find((a) => a.id === id);
  if (!area) return null;
  if (area.primary) return teamKey;
  return state.bindings[id] ?? null;
}
