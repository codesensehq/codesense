// SPDX-License-Identifier: MIT
/**
 * A satellite's keyboard: the keydown body `main` runs (`handleShortcutKeydown`), with the
 * satellite's gate, dispatching each match by the forward rule (`dispatchSatelliteMenuAction`):
 * a `focused` action's runner acts here, anything else shows `main` and runs there.
 * `satellite-root.tsx` mounts it.
 */
import { useEffect } from "react";

import { handleShortcutKeydown } from "@/shared/hooks/handle-shortcut-keydown";
import type { DispatchGateState } from "@/shared/lib/shortcuts/is-dispatchable";
import type { ShortcutAction } from "@/shared/lib/shortcuts/registry";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";

import { dispatchSatelliteMenuAction } from "./menu-listener";

/** The gate a `tab` or empty satellite matches keys under. It holds no workspace, so nothing
 *  here gates a workspace key: the terminal and workspace-close keys match and forward, and
 *  `main` gates them on arrival, as it gates every `main` action. It has no Settings tab and no
 *  Agents row popup. */
export function satelliteGate(): DispatchGateState {
  return {
    settingsPanelOpen: false,
    hasActiveWorkspace: true,
    hasTeam: true,
    rowPopupFocused: false,
  };
}

/** A satellite leaves a dashboard command's chord alone: its frames are `main`'s to run. */
export function satelliteClaims(action: ShortcutAction): boolean {
  return !action.command;
}

function runInSatellite(action: ShortcutAction): void {
  void dispatchSatelliteMenuAction(action.id, "key");
}

/** The satellite's document keydown handler, while mounted. */
export function useSatelliteShortcutHandler(): void {
  const shortcuts = useShortcutsStore((s) => s.shortcuts);
  useEffect(() => {
    const handler = (e: KeyboardEvent) =>
      handleShortcutKeydown(e, {
        shortcuts,
        gate: satelliteGate,
        claims: satelliteClaims,
        run: runInSatellite,
      });
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [shortcuts]);
}
