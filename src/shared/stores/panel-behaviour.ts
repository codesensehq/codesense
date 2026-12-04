// SPDX-License-Identifier: MIT
/**
 * The panel behaviour module's one reader and one writer of the person's choice
 * (`settings.panels`, see `@/shared/lib/panel-behaviour`). The Settings row, the panel's edge menu
 * and ⌘K all set a panel's mode through `setPanelMode`.
 */
import {
  panelMode,
  withPanelMode,
  type PanelId,
  type PanelMode,
} from "@/shared/lib/panel-behaviour";

import { useViewerStore } from "./viewer-store";

/** `panel`'s mode, live. */
export function usePanelMode(panel: PanelId): PanelMode {
  return useViewerStore((s) => panelMode(s.settings.panels, panel));
}

/** `panel`'s mode now. */
export function getPanelMode(panel: PanelId): PanelMode {
  return panelMode(useViewerStore.getState().settings.panels, panel);
}

/** Saves `mode` as `panel`'s. */
export function setPanelMode(panel: PanelId, mode: PanelMode): void {
  const { settings, updateSettings } = useViewerStore.getState();
  if (panelMode(settings.panels, panel) === mode) return;
  updateSettings({ panels: withPanelMode(settings.panels, panel, mode) });
}

/** Switches `panel` to the other mode. */
export function togglePanelMode(panel: PanelId): void {
  setPanelMode(panel, getPanelMode(panel) === "over" ? "push" : "over");
}
