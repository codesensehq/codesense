// SPDX-License-Identifier: MIT
/**
 * A satellite's keyboard: the keydown body `main` runs (`handleShortcutKeydown`), with the
 * satellite's gate, dispatching each match by the forward rule (`dispatchSatelliteMenuAction`):
 * a `focused` action's runner acts here, anything else shows `main` and runs there.
 * ⌘W never forwards: it closes this satellite's item, or the window when it is empty
 * (`closeForCmdW`). `satellite-root.tsx` mounts it.
 */
import { useEffect } from "react";

import { closeForCmdW } from "@/app/close-for-cmd-w";
import { handleShortcutKeydown } from "@/shared/hooks/handle-shortcut-keydown";
import { closeCurrentWindow } from "@/shared/lib/current-window";
import { isCmdW } from "@/shared/lib/focus-utils";
import { logger } from "@/shared/lib/logger";
import type { DispatchGateState } from "@/shared/lib/shortcuts/is-dispatchable";
import type { ShortcutAction } from "@/shared/lib/shortcuts/registry";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";

import { dispatchSatelliteMenuAction, satelliteKind } from "./menu-listener";
import { closeFocusedItem } from "./move-item";
import { sliceSource } from "./slice";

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

/** ⌘W in this satellite, from its keys and its frames' close-tab request alike. */
export function closeSatelliteForCmdW(): void {
  closeForCmdW({
    window: "satellite",
    kind: satelliteKind(sliceSource().current()),
    closeItem: closeFocusedItem,
    closeWindow: () => {
      closeCurrentWindow().catch((err: unknown) =>
        logger.warn("windows", `closing this window failed — ${String(err)}`),
      );
    },
  });
}

/** The satellite's document keydown handler, while mounted. */
export function useSatelliteShortcutHandler(): void {
  const shortcuts = useShortcutsStore((s) => s.shortcuts);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isCmdW(e)) {
        e.preventDefault();
        closeSatelliteForCmdW();
        return;
      }
      handleShortcutKeydown(e, {
        shortcuts,
        gate: satelliteGate,
        claims: satelliteClaims,
        run: runInSatellite,
      });
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [shortcuts]);
}
