// SPDX-License-Identifier: MIT
/**
 * SW-RP-1: bridges the panel registry + right-pane layout to the native
 * View → Panels submenu. The registry is the single source of truth — the menu
 * is rebuilt (wholesale) whenever the set of registered panels or their
 * layout membership changes, so a newly-registered panel (e.g. the Agent from
 * SW-GS-10) appears automatically with no per-panel menu code.
 */
import { useEffect } from "react";

import { logger } from "@/shared/lib/logger";
import { isRightSlot } from "@/features/viewer/lib/terminal-column";
import { readTileKeysFlag, tileKeysOn } from "@/features/viewer/lib/tile-key-actions";
import {
  NAV_MENU_ITEMS,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
} from "@/shared/lib/shortcuts/registry";
import { getEffectiveShortcut, useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { rebuildMenu, type NavMenuEntry, type PanelMenuEntry } from "@/tauri/commands";

import {
  isPanelListable,
  listPanels,
  usePanelRegistry,
  type PanelDefinition,
} from "./panel-registry";
import { useSlotAreas } from "../slots/slot-areas";

import { addPanelToRightPane, removePanelFromRightPane } from "./right-pane-actions";
import { findPanelLocation } from "./right-pane-layout";

/** Menu-item id prefix marking a panel toggle (vs a shortcut action). */
export const PANEL_MENU_ID_PREFIX = "panel:";

/** The registered panels OFFERED in the menu. The single basis shared by the
 *  menu entries AND the rebuild signature, so the two can never disagree about
 *  which panels are checkable. SW-AU-38 (AC-0): drops panels flagged
 *  `offerable: false` — a retired surface that stays registered so saved layouts
 *  render but is no longer offered for re-adding — UNLESS it is currently present
 *  in the layout. A retired panel can still land in the layout from a saved
 *  layout; since the menu uncheck is the ONLY removal vector (panels have no
 *  close button), a present retired panel must keep its checked entry so the
 *  user can remove it. Once removed it drops from the menu again (can't be
 *  re-added — the add-branch refuses a non-offerable id). */
function listedPanels(): PanelDefinition[] {
  const layout = useViewerStore.getState().rightPaneLayout;
  return listPanels().filter((p) => isPanelListable(p, findPanelLocation(layout, p.id) !== null));
}

/** Build the checkable Panels entries from the registry + the layout, so the
 *  check marks reflect the pane the user is looking at. None with the tiles flag on: the pinned
 *  edge takes the right pane's place, so the menu has no Panels submenu. */
export function buildPanelMenuEntries(): PanelMenuEntry[] {
  if (tileKeysOn()) return [];
  const layout = useViewerStore.getState().rightPaneLayout;
  return listedPanels().map((p) => ({
    id: p.id,
    label: p.title,
    checked: findPanelLocation(layout, p.id) !== null,
  }));
}

/** Build the curated nav entries for the native Go submenu: the registry's
 *  authoritative {@link NAV_MENU_ITEMS} with each id's live effective accelerator
 *  resolved at build time, so a rebind/relabel in Settings flows through on the
 *  next rebuild with no Rust change and no duplicated keystroke. A `hidden` action, or one that
 *  can't act where focus is (`unavailableReason`), is left out. */
export function buildNavMenuEntries(): NavMenuEntry[] {
  return NAV_MENU_ITEMS.filter(
    (item) => !leftOut(SHORTCUT_ACTIONS.find((action) => action.id === item.id)),
  ).map((item) => ({
    id: item.id,
    label: item.label,
    accelerator: getEffectiveShortcut(item.id),
  }));
}

/** The native menu items whose name follows app state, each pushed with the registry's name for
 *  it now: ⌘J's reads "Toggle Right Bar" with the tiles flag on, and ⌥⌘B's "Show File Area"
 *  while the area is hidden. */
const NAMED_MENU_ITEMS = ["viewer.toggle-right-pane", "viewer.toggle-file-area"];

/** Each {@link NAMED_MENU_ITEMS} id's name in the registry, for the native menu. */
export function buildMenuLabels(): Record<string, string> {
  return Object.fromEntries(
    SHORTCUT_ACTIONS.filter((action) => NAMED_MENU_ITEMS.includes(action.id)).map((action) => [
      action.id,
      action.label,
    ]),
  );
}

/** Whether an action's native item is left out now: gone for this session (`hidden`), or unable
 *  to act where focus is (`unavailableReason`). */
function leftOut(action: ShortcutAction | undefined): boolean {
  return !!action && (!!action.hidden?.() || !!action.unavailableReason?.());
}

/** The registry actions whose native items are left out now (`leftOut`): the right bar's toggles
 *  under the right slot, Arrange and Even sizes while the right slot has focus. */
function buildMenuHidden(): string[] {
  return SHORTCUT_ACTIONS.filter(leftOut).map((action) => action.id);
}

/** Rebuild the native menu with the current shortcut overrides + panels + nav + names + the
 *  items left out.
 *  The single caller of the raw command — the shortcut rebind path, the
 *  panel-sync hook, and the nav section all route through here so none wipes the
 *  others' items. */
export function rebuildNativeMenu(): void {
  const overrides = useShortcutsStore.getState().shortcuts;
  rebuildMenu(
    overrides,
    buildPanelMenuEntries(),
    buildNavMenuEntries(),
    buildMenuLabels(),
    buildMenuHidden(),
  ).catch((e) => {
    logger.warn("panel-menu", `rebuildNativeMenu failed — ${e}`);
  });
}

/** Handle a `menu:action` whose id is a panel toggle. Returns false if the id
 *  is not a panel id (caller falls back to the shortcut registry). The
 *  present→remove / absent→add toggle and every placement guard live in the
 *  shared `right-pane-actions` seam (SW-WG-3 AC-9) that the gallery also calls,
 *  so the two surfaces can never diverge. */
export function handlePanelMenuAction(menuId: string): boolean {
  if (!menuId.startsWith(PANEL_MENU_ID_PREFIX)) return false;
  const panelId = menuId.slice(PANEL_MENU_ID_PREFIX.length);
  const layout = useViewerStore.getState().rightPaneLayout;
  const present = findPanelLocation(layout, panelId) !== null;
  if (present) removePanelFromRightPane(panelId);
  else addPanelToRightPane(panelId);
  return true;
}

/** Signature of what the menu depends on: the registered panel set + which of
 *  them are present in the layout + whether the right slot has the right edge.
 *  Excludes sizes/collapse/active tab so the menu isn't rebuilt on every
 *  resize/collapse/tab switch. */
function menuMembershipSignature(): string {
  const layout = useViewerStore.getState().rightPaneLayout;
  // The same `listedPanels` basis the menu is built from.
  const available = listedPanels();
  // Include id+title (a re-register with a new label must refresh the menu) and
  // which panels are present (the check marks). Excludes size/collapse/active so
  // resizes and tab switches don't churn the native menu.
  const labels = available.map((p) => `${p.id}:${p.title}`);
  const present = available
    .filter((p) => findPanelLocation(layout, p.id) !== null)
    .map((p) => p.id);
  const slot = isRightSlot(useViewerStore.getState()) ? "right-slot" : "";
  const fileArea = useViewerStore.getState().fileArea.hidden ? "area-hidden" : "";
  return `${labels.slice().sort().join(",")}|${present.slice().sort().join(",")}|${slot}|${fileArea}|${buildMenuHidden().join(",")}`;
}

/** Keep the native Panels submenu in sync with the registry + layout
 *  membership. Mount once near the app root. */
export function useRightPaneMenuSync(): void {
  useEffect(() => {
    // Defensive: in some test harnesses the stores are mocked without the
    // zustand `subscribe` API — no-op rather than crash the app shell.
    if (
      typeof useViewerStore.subscribe !== "function" ||
      typeof usePanelRegistry.subscribe !== "function"
    ) {
      return;
    }
    let sig = menuMembershipSignature();
    rebuildNativeMenu();
    // ⌘J's name and the Panels submenu follow the tiles flag, read once at boot: rebuild once
    // it is read as on.
    let live = true;
    void readTileKeysFlag().then((on) => {
      if (on && live) rebuildNativeMenu();
    });
    const onChange = () => {
      const next = menuMembershipSignature();
      if (next !== sig) {
        sig = next;
        rebuildNativeMenu();
      }
    };
    const unsubRegistry = usePanelRegistry.subscribe(onChange);
    const unsubViewer = useViewerStore.subscribe(onChange);
    // The area focus is in decides which actions can act (`unavailableReason`): only a change of
    // it is read, and the signature rebuilds the menu only when what it leaves out flips (focus
    // moving into or out of right), not on every focus move.
    const unsubAreas = useSlotAreas.subscribe((s, was) => {
      if (s.focused !== was.focused) onChange();
    });
    return () => {
      live = false;
      unsubRegistry();
      unsubViewer();
      unsubAreas();
    };
  }, []);
}
