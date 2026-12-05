// SPDX-License-Identifier: MIT
/**
 * The panel behaviour module's one reader and one writer of the person's choice
 * (`settings.panels`, see `@/shared/lib/panel-behaviour`). The Settings row, the panel's menu and
 * ⌘K all set a panel's mode through `setPanelMode`, and its full screen through
 * `setPanelFullscreen`. The right panel's visibility and size are kept where they were saved before
 * the module (`rightPaneOpen`, `rightPaneRatio`) and read and written here.
 */
import {
  panelBehaviour,
  panelMode,
  withPanelMode,
  withPanelPart,
  type PanelId,
  type PanelMode,
} from "@/shared/lib/panel-behaviour";

import { useViewerStore, type ViewerState } from "./viewer-store";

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

/** Whether `panel` fills the window, live. */
export function usePanelFullscreen(panel: PanelId): boolean {
  return useViewerStore((s) => panelBehaviour(s.settings.panels, panel).fullscreen);
}

/** Whether `panel` fills the window now. */
export function getPanelFullscreen(panel: PanelId): boolean {
  return panelBehaviour(useViewerStore.getState().settings.panels, panel).fullscreen;
}

/** Saves whether `panel` fills the window. */
export function setPanelFullscreen(panel: PanelId, on: boolean): void {
  const { settings, updateSettings } = useViewerStore.getState();
  if (panelBehaviour(settings.panels, panel).fullscreen === on) return;
  updateSettings({ panels: withPanelPart(settings.panels, panel, { fullscreen: on }) });
}

/** Fills the window with `panel`, or gives the window back. */
export function togglePanelFullscreen(panel: PanelId): void {
  setPanelFullscreen(panel, !getPanelFullscreen(panel));
}

/** A panel's visibility and size saved before this module, read and written where they were
 *  saved: the right panel's are `rightPaneOpen` and `rightPaneRatio` (its share of the main row). A
 *  panel with none keeps them in `settings.panels`. */
interface KeptParts {
  visible: (s: ViewerState) => boolean;
  setVisible: (open: boolean) => void;
  size: (s: ViewerState) => number | null;
  setSize: (ratio: number) => void;
}
const KEPT: Partial<Record<PanelId, KeptParts>> = {
  right: {
    visible: (s) => s.rightPaneOpen,
    setVisible: (open) => useViewerStore.getState().setRightPaneOpen(open),
    size: (s) => s.rightPaneRatio,
    setSize: (ratio) => useViewerStore.getState().setRightPaneRatio(ratio),
  },
};

const visibleIn = (s: ViewerState, panel: PanelId) =>
  KEPT[panel]?.visible(s) ?? panelBehaviour(s.settings.panels, panel).visible;
const sizeIn = (s: ViewerState, panel: PanelId) =>
  KEPT[panel]?.size(s) ?? panelBehaviour(s.settings.panels, panel).size;

/** Whether `panel` shows, live. */
export function usePanelVisible(panel: PanelId): boolean {
  return useViewerStore((s) => visibleIn(s, panel));
}

/** Whether `panel` shows now. */
export function getPanelVisible(panel: PanelId): boolean {
  return visibleIn(useViewerStore.getState(), panel);
}

/** Shows or hides `panel`. Hidden, it gives the window back too, so the next show draws it beside
 *  main. Only the person's toggle calls it (⌘J, the kept edge, a menu, ⌘K, or an agent asked
 *  through MCP); a layout never folds a panel. */
export function setPanelVisible(panel: PanelId, open: boolean): void {
  if (!open) setPanelFullscreen(panel, false);
  const kept = KEPT[panel];
  if (kept) return kept.setVisible(open);
  const { settings, updateSettings } = useViewerStore.getState();
  if (panelBehaviour(settings.panels, panel).visible === open) return;
  updateSettings({ panels: withPanelPart(settings.panels, panel, { visible: open }) });
}

/** `panel`'s size, live: its share of the row or column it shares with main, or null for its
 *  own default. */
export function usePanelSize(panel: PanelId): number | null {
  return useViewerStore((s) => sizeIn(s, panel));
}

/** Saves `panel`'s size. Only the person's drag or keys call it: a narrow window changes what is
 *  drawn, never the kept size. */
export function setPanelSize(panel: PanelId, ratio: number): void {
  const kept = KEPT[panel];
  if (kept) return kept.setSize(ratio);
  const { settings, updateSettings } = useViewerStore.getState();
  updateSettings({ panels: withPanelPart(settings.panels, panel, { size: ratio }) });
}
