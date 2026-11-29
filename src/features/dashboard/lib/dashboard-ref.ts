// SPDX-License-Identifier: MIT
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { DashboardRef } from "@/tauri/commands";

export function dashboardRefKey(ref: DashboardRef): string {
  const team = ref.scope === "team" ? `:${ref.team}` : "";
  return `dashboard:${ref.scope}:${ref.org}${team}/${ref.id}`;
}

/** The ref a `dashboardRefKey` names; null for any other text, and for a key whose org, team or
 *  id the group store's leaf-id grammar refuses. */
export function dashboardRefOfKey(key: string): DashboardRef | null {
  const ref = tileRefOfKey(key);
  return ref?.kind === "dashboard" ? ref.ref : null;
}
