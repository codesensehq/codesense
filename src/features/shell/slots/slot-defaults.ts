// SPDX-License-Identifier: MIT
/**
 * A first launch's slot defaults: each area in the record that is registered and has never shown
 * a workspace gets its saved workspace, opened without becoming the team's active one and placed
 * the way a pick from the area's picker places it (`placeInArea`: `sendWorkspaceToArea`, then the
 * area's show). Once per app start, after the saved layout is back and the saved workspaces are
 * ready, and never on a later launch. Nothing here names an area or a workspace.
 */
import { FIRST_LAUNCH_SLOT_DEFAULTS } from "@/features/shell/lib/first-launch-slots";
import { placeInArea } from "@/features/shell/lib/right-area";
import {
  openSavedWorkspaceAside,
  whenSavedWorkspacesReady,
} from "@/features/viewer/lib/named-workspaces-app";

import { useSlotAreas } from "./slot-areas";

/** How long an area may take to register before its default is given up: an area whose setting
 *  is off never registers. */
const REGISTER_GIVE_UP_MS = 1500;

let applied = false;

/** Test seam: forget that this app start has applied its defaults. */
export function resetSlotDefaultsForTests(): void {
  applied = false;
}

/** Settles true once area `id` is registered, or false after `REGISTER_GIVE_UP_MS`. */
export function whenAreaRegistered(id: string): Promise<boolean> {
  const registered = () => useSlotAreas.getState().areas.some((a) => a.id === id);
  if (registered()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      stop();
      clearTimeout(timer);
      resolve(ok);
    };
    const stop = useSlotAreas.subscribe(() => {
      if (registered()) done(true);
    });
    const timer = setTimeout(() => done(false), REGISTER_GIVE_UP_MS);
  });
}

/**
 * Applies `defaults` (area id → saved workspace id) on a first launch, once per app start. An
 * area that isn't registered, already shows a workspace, or whose workspace can't be opened is
 * left as it is. True when it placed any.
 */
export async function applyFirstLaunchSlotDefaults(
  firstLaunch: boolean,
  defaults: Readonly<Record<string, string>> = FIRST_LAUNCH_SLOT_DEFAULTS,
): Promise<boolean> {
  if (!firstLaunch || applied) return false;
  applied = true;
  if (!(await whenSavedWorkspacesReady())) return false;
  let placed = false;
  for (const [area, workspaceId] of Object.entries(defaults)) {
    if (!(await whenAreaRegistered(area))) continue;
    if (useSlotAreas.getState().bindings[area] !== undefined) continue;
    const teamKey = await openSavedWorkspaceAside(workspaceId);
    if (teamKey && placeInArea(area, teamKey, workspaceId)) placed = true;
  }
  return placed;
}
