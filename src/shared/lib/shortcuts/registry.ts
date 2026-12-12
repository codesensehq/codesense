// SPDX-License-Identifier: MIT
import { openAgentsDock } from "@/features/viewer/lib/open-agents-dock";
import { usePanelRegistry } from "@/features/shell/right-pane/panel-registry";
import { selectRenderableLayout } from "@/features/shell/right-pane/right-pane-layout";
import { runDashboardCommand } from "@/features/dashboard/lib/dashboard-commands";
import { dashboardRefKey } from "@/features/dashboard/lib/dashboard-ref";
import { openNewNote } from "@/features/notes/lib/open-note";
import { hasLiveFrames } from "@/features/dashboard/lib/frame-lifecycle";
import { resolveSlot, revealSlot } from "@/features/shell/slots/reveal-slot";
import { isRunningAgent } from "@/features/viewer/lib/hand-agents";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { isFleetAgent } from "@/features/viewer/lib/agent-rows";
import {
  flipFocusedAgentTile,
  keyboardWorkspaceOf,
  storyKeyOnFocusedAgentTile,
} from "@/features/viewer/lib/agent-tile-keys";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { storyDocOf } from "@/shared/lib/story-doc";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { beginContextNavigation } from "@/shared/lib/context-navigation";
import { create } from "zustand";
import { isMac, isReservedForDashboardCommand } from "./keystroke";
import { terminalChord } from "./terminal-chord";
import { requestNewWorkspaceTerminal } from "@/features/viewer/lib/new-workspace-terminal";
import { openPartyChat } from "@/features/viewer/lib/open-party-tab";
import {
  flipAgentView,
  useAgentInboxRailStore,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { toast } from "sonner";
import { NEEDS_WORKSPACE } from "./is-dispatchable";
import {
  liveStoryDashboardDeps,
  openStoryDashboard,
} from "@/features/dashboard/lib/open-story-dashboard";
import { STORY_DASHBOARD_ACTION_ID } from "@/features/dashboard/lib/story-dashboard-action-id";
import { openAppSettings } from "@/features/settings/lib/open-settings";
import { openCodesenseDocs } from "@/features/org/lib/codesense-docs-landing";
import { canExportToPdf, exportViewerToPdf } from "@/features/viewer/lib/export-pdf";
import {
  toggleNavCollapsed,
  toggleRightPaneWithFocus,
  revealOrToggleTerminal,
} from "@/features/viewer/lib/focus-cascade";
import { useConfigStore } from "@/shared/stores/config-store";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  getActiveTeamKey,
  parseRootWorkspaceId,
  NO_TEAM_SENTINEL,
  teamKeyHasTeam,
} from "@/shared/lib/team-key";
import { useUiStore } from "@/shared/stores/ui-store";
import {
  useViewerStore,
  expandedGridWorkspaceId,
  tabGridTargetId,
  tilesArrangeLayout,
  selectActiveTerminalTab,
  workspacePanedTabIds,
} from "@/shared/stores/viewer-store";
import { getActiveWorkspaceContext } from "@/shared/hooks/use-active-workspace-context";
import {
  contextBack,
  contextForward,
  switchContext,
  recordContextChange,
} from "@/features/viewer/lib/context-switch";
import { getKindCapabilities } from "@/shared/lib/workspace-kind-capabilities";
import { focusAdjacentPane, type FocusDirection } from "@/features/viewer/lib/directional-focus";
import {
  actingTabTileOf,
  closeFocusedTile,
  cycleTileArrangement,
  evenOutTiles,
  focusTileToward,
  moveFocusedTabToward,
  pickFocusedTab,
  redoTileLayout,
  reopenLastClosed,
  shiftFocusedTab,
  stepFocusedTab,
  moveFocusedGroupToward,
  spanFocusedGroupToward,
  tileKeysOn,
  toggleFocusedGroupExpand,
  toggleTileExpand,
  undoTileLayout,
} from "@/features/viewer/lib/tile-key-actions";
import { openActingTileTabMenu, splitActingTileTab } from "@/features/viewer/lib/tile-tab-palette";
import { openNavFileToTheSide } from "@/features/viewer/lib/nav-open-to-the-side";
import {
  isFocusInFileArea,
  reopenFileAreaTab,
  toggleFileArea,
  toggleFileAreaExpanded,
} from "@/features/shell/file-area/file-area";
import { requestSendList } from "@/features/shell/file-area/file-area-send";
import {
  focusActiveWorkspaceTerminal,
  navigateEpicRail,
} from "@/features/viewer/lib/focus-cascade";
import { flashBlockedNavForWorkspace } from "@/features/viewer/lib/blocked-nav-cue";
import { openInboxWherever, openLastPinOverlay } from "@/features/shell/lib/pinned-edge-store";
import {
  RIGHT_AREA,
  hasAreaSwitcher,
  openAreaSwitcher,
  setRightAreaOpen,
} from "@/features/shell/lib/right-area";
import { toggleGlobalPane, toggleGlobalPaneFullscreen } from "@/features/shell/lib/global-panes";
import { focusedSlotArea } from "@/features/shell/slots/slot-areas";
import {
  LEFT_NAV_VIEWS,
  showNavViewOrCollapse,
  type LeftNavView,
} from "@/features/workspaces-nav/lib/left-nav-view";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import {
  BOTTOM_SLOT_LANDMARK_ORDER,
  MAIN_RIGHT_SLOT_LANDMARK_ORDER,
  MAIN_SLOT_LANDMARK_ORDER,
  RIGHT_SLOT_LANDMARK_ORDER,
  focusLandmark,
  LANDMARK_ORDER,
  withFileAreaOnLeft,
} from "@/shared/tiling/landmarks";
import {
  BOTTOM_AREA,
  isBottomSlot,
  isMainSlot,
  isRightSlot,
} from "@/features/viewer/lib/terminal-column";
import { endWorkspace, hideWorkspace } from "@/features/viewer/lib/terminal-close";
import {
  exportFocusedFileTile,
  toggleMetadataInFocusedFileTile,
} from "@/features/viewer/lib/tile-file-focus";
import {
  clearFocusedTerminal,
  findInFocusedTerminal,
  jumpToTerminalTab,
  splitTerminal,
  newTerminalTab,
  isFocusInOtherEditor,
  renameFocusedTab,
  reopenClosedTab,
  stepExpand,
  jumpToWhatNeedsYou,
} from "@/features/viewer/lib/terminal-tab-keys";
import {
  newShellInFocusedAgentTile,
  newShellInFocusedTile,
  splitFocusedTileWithShell,
} from "@/features/viewer/lib/tile-new-shell";
import { openFocusedTileNewTab } from "@/features/viewer/lib/tile-new-tab-request";
import { requestNewMenu } from "@/features/dashboard/lib/new-doc-host";
import { renameFocusedTileTab } from "@/features/viewer/lib/tile-tab-rename";
import { samePath } from "@/shared/lib/path";
import { capabilityOn, type CapabilityKey } from "@/shared/lib/capabilities";
import { backForwardStepTabs } from "@/shared/lib/focus-utils";
import { PANEL_LABELS, panelModeLabel, type PanelId } from "@/shared/lib/panel-behaviour";
import { getPanelMode, togglePanelMode } from "@/shared/stores/panel-behaviour";
import {
  closeWorkspaceInShell,
  endWorkspaceInShell,
  forwardFromTabOrEmpty,
  runsHere,
  shellRunsHere,
  stepTabsInShellTile,
} from "./satellite-runners";
import { SHOW_MAIN_ACTION } from "@/shared/windows/show-main-action";
import { NEXT_WINDOW_ACTION } from "@/shared/windows/next-window-action";
import {
  CLOSE_ITEM_ACTION,
  MOVE_ITEM_TO_MAIN_ACTION,
  MOVE_ITEM_TO_NEW_WINDOW_ACTION,
} from "@/shared/windows/move-item";

/**
 * Canonical action registry for every configurable keyboard shortcut +
 * menu-mirrored action. Single source of truth consumed by:
 *   - the registry-driven keyboard handler (`useShortcutHandler`)
 *   - the Settings → Shortcuts UI
 *   - the Rust menu's frontend dispatcher (via `menu:action` events)
 *   - all tooltip hints that display the current keystroke
 *
 * `run()` is called imperatively (outside React render). Each action
 * mirrors the behavior of the inline `keydown` branch it replaces,
 * including focus side-effects (via the `focus-cascade` util) and
 * precondition guards (e.g., Switch Workspace requires 2+ workspaces).
 *
 * Every action acts on the active team (`getActiveWorkspaceContext`): the CLI, the bar, the nav,
 * the document and the right pane all show that one team. Workspace-scoped actions
 * (`scope: "workspace"`) no-op when the active team has no focused workspace.
 */

/** Prefer the focused pane, then the visible overlay, then the first expanded section. */
function activeRightPanePanel(teamKey: string): string | undefined {
  const viewer = useViewerStore.getState();
  if (!viewer.rightPaneOpen) return;
  const registered = usePanelRegistry.getState().panels;
  const panels = selectRenderableLayout(viewer.rightPaneLayout, (id) => registered[id] != null)
    .sections.filter((s) => !s.collapsed)
    .map((s) => s.group.activePanelId);
  return (
    panels.find((panelId) =>
      hasLiveFrames(
        (frame) =>
          frame.slotId === "right-pane" &&
          frame.panelId === panelId &&
          frame.element === document.activeElement,
      ),
    ) ??
    panels.find((panelId) => panelId === viewer.maximizedPanel[teamKey]) ??
    panels[0]
  );
}

/** Positional workspace jumps (`Cmd+1..9`). One source of truth for the count so
 *  the generated `viewer.jump-workspace-N` actions and the nav-axis grouping that
 *  lists them can never disagree. */
const JUMP_WORKSPACE_COUNT = 9;

/** The id of the Nth positional workspace jump — the single owner of the id
 *  format, shared by the action generator and the nav-axis grouping below. */
const jumpWorkspaceActionId = (n: number): string => `viewer.jump-workspace-${n}`;

/** Positional terminal-tab jumps (`Cmd+Opt+1..9`) within the focused tile. */
const JUMP_TERMINAL_TAB_COUNT = 9;

/** The id of the Nth positional terminal-tab jump. */
const jumpTerminalTabActionId = (n: number): string => `viewer.jump-terminal-tab-${n}`;

/** Directional pane-focus axes, in reading order. Single source for both the
 *  generated `viewer.focus-pane-*` actions and the nav-axis grouping. */
const FOCUS_PANE_DIRECTIONS = [
  { dir: "left", arrow: "ArrowLeft", label: "Left" },
  { dir: "right", arrow: "ArrowRight", label: "Right" },
  { dir: "up", arrow: "ArrowUp", label: "Up" },
  { dir: "down", arrow: "ArrowDown", label: "Down" },
] as const;

/** The id of a directional pane-focus action — the single owner of the id
 *  format, shared by the action generator and the nav-axis grouping below. */
const focusPaneActionId = (dir: string): string => `viewer.focus-pane-${dir}`;

/** The id of a move of the focused tile's tab toward a side. */
const moveTileTabActionId = (dir: string): string => `viewer.move-tab-${dir}`;
/** The id of a move of the focused tile group toward a side. */
const moveTileGroupActionId = (dir: string): string => `viewer.move-tile-group-${dir}`;
/** The id of a span of the focused tile group toward a side. */
const spanTileGroupActionId = (dir: string): string => `viewer.span-tile-group-${dir}`;

/** Full width for ←/→, full height for ↑/↓: either arrow of an axis toggles the same view. */
const FULL_TILE_VIEWS = FOCUS_PANE_DIRECTIONS.map(({ dir, arrow, label }) => {
  const width = dir === "left" || dir === "right";
  return {
    id: `viewer.full-${width ? "width" : "height"}-tile-${dir}`,
    arrow,
    label: `Toggle Full ${width ? "Width" : "Height"} (${label})`,
    mode: width ? ("width" as const) : ("height" as const),
  };
});

/**
 * SW-EW-46 (D6): resolve the `(activePaneId, switchFn)` that drives directional
 * pane focus for the CURRENT mode. When the expanded workspace shows its terminals
 * as a grid, the panes are its cells — each carries its tab id as
 * `data-pane-id`, so nav moves the active tab and lands the cursor in
 * that cell. Otherwise the panes are the workspace tiles (today's behavior). Both
 * feed the same geometric `focusAdjacentPane`; only the id space + switch action
 * differ, so the branch lives here once and the bubble action + the capture-phase
 * intercept (which dispatches the same `run()`) share it.
 */
function resolvePaneNav(
  teamKey: string,
  fallbackWorkspaceId: string,
): { activePaneId: string; switchFn: (tk: string, id: string) => void } {
  const store = useViewerStore.getState();
  const gridWs = expandedGridWorkspaceId(store, teamKey);
  if (gridWs) {
    // Start traversal from the active cell — but only if the active tab is actually
    // paned; otherwise (e.g. the user selected a bar tab that isn't a cell) fall back
    // to the first cell so arrows never start from an off-screen pane id and no-op.
    // `gridWs` is gridded, so the paned list is guaranteed non-empty.
    const paned = workspacePanedTabIds(store, teamKey, gridWs);
    const active = selectActiveTerminalTab(store, teamKey, gridWs);
    const cellId = active && paned.includes(active) ? active : paned[0];
    return {
      activePaneId: cellId,
      switchFn: (tk, tabId) => useViewerStore.getState().setActiveTerminalTab(tk, tabId, gridWs),
    };
  }
  return {
    activePaneId: fallbackWorkspaceId,
    switchFn: (tk, id) => switchContext({ teamKey: tk, workspaceId: id }, "nav"),
  };
}

/** ⇧⌘] and ⇧⌘[ (and ⌘] and ⌘[ in a tile): the next or previous tab of the focused tile with tiles
 *  on, else of the active workspace's terminal, wrapping; the blocked cue when it has one tab. */
function cycleTabs(way: "next" | "prev"): void {
  if (stepFocusedTab(way)) return;
  const { teamKey, workspace } = getActiveWorkspaceContext();
  if (!workspace) return;
  if (useViewerStore.getState().cycleTerminalTab(teamKey, way))
    focusActiveWorkspaceTerminal(teamKey);
  else flashBlockedNavForWorkspace(workspace.id, "pulse");
}

/** Whether the main window's bottom is a workspace slot (its full-screen toggle does nothing). */
const inBottomSlot = () => isBottomSlot(useViewerStore.getState());
/** Whether the right slot has the main window's right edge: the right bar and its toggles are
 *  gone, not disabled. */
const inRightSlot = () => isRightSlot(useViewerStore.getState());
const notRightSlot = () => !inRightSlot();
/** A panel's over/push switch, through the panel behaviour module as its Settings row and edge
 *  menu: one per panel, offered while `wired` says the panel reads its mode. The palette row names
 *  the mode it switches to. */
const panelModeAction = (panel: PanelId, wired: () => boolean): ShortcutAction => ({
  id: `viewer.panel-mode-${panel}`,
  label: `${PANEL_LABELS[panel]}: Over Main or Push`,
  menuPath: ["View", `${PANEL_LABELS[panel]}: Over Main or Push`],
  paletteLabel: () => {
    const next = getPanelMode(panel) === "over" ? "push" : "over";
    return `${PANEL_LABELS[panel]}: ${panelModeLabel(panel, next)}`;
  },
  defaultKeystroke: "",
  scope: "global",
  palette: "View",
  available: wired,
  windowScope: "main",
  run: () => togglePanelMode(panel),
});
/** The main window's F6 stops: with the bottom slot, its strip leads the slot's stops; with main
 *  the slot, main's stops lead, then the right edge, then the bottom's. */
const landmarkOrder = () => {
  const right = inRightSlot();
  const state = useViewerStore.getState();
  if (isMainSlot(state)) {
    const order = right ? MAIN_RIGHT_SLOT_LANDMARK_ORDER : MAIN_SLOT_LANDMARK_ORDER;
    // The file area on main's left is visited right after the nav.
    return state.fileArea.side === "left" ? withFileAreaOnLeft(order) : order;
  }
  if (right) return RIGHT_SLOT_LANDMARK_ORDER;
  return inBottomSlot() ? BOTTOM_SLOT_LANDMARK_ORDER : LANDMARK_ORDER;
};
/** ⌥⌘B's name: Hide File Area while the area shows, Show File Area while it is hidden. */
const fileAreaToggleLabel = () =>
  useViewerStore.getState().fileArea.hidden ? "Show File Area" : "Hide File Area";
/** While the right slot holds focus, why Arrange and Even sizes do nothing there yet: they act
 *  on main's tiles only. */
export const ARRANGE_NOT_IN_RIGHT =
  "Not yet available: Arrange and Even sizes don't reach the right slot yet.";
const arrangeNotInRight = () =>
  inRightSlot() && focusedSlotArea() === RIGHT_AREA ? ARRANGE_NOT_IN_RIGHT : undefined;

/** A workspace key that acts on tiles, with no tile to act on and no workspace focused: it took
 *  the key, so it says why nothing happened rather than nothing. */
const sayNoWorkspace = () => void toast(NEEDS_WORKSPACE, { id: "needs-workspace" });

export interface ShortcutAction {
  id: string;
  label: string;
  /** Two-tuple: [submenu, item]. Omit when the action is not in the menu. */
  menuPath?: readonly [string, string];
  defaultKeystroke: string;
  /** `global` — always fires. `workspace` — only when a workspace is focused in the active
   *  team or a tile group on screen, so not in the empty/minimized-roster state; on the
   *  Settings tab only the terminal section's. `team` — fires whenever a team is open, including
   *  the empty state (so tray nav like Cmd+1..9 / flip can reopen a minimized chip when nothing is
   *  focused); on the Settings tab all but the document's. */
  scope: "global" | "workspace" | "team";
  /** A `workspace` action that also acts on the focused tile: with tile groups on screen and no
   *  workspace focused it still fires. Any other `workspace` action says it needs a workspace
   *  there (`unavailableHere`). */
  tiles?: true;
  /** On macOS, match ⌘ only for `CmdOrCtrl` — never the Control chord, which is
   *  shell input when the key comes from a terminal (⌃T, ⌃F, ⌃K…). */
  macCmdOnly?: boolean;
  /** `false`: no key in a terminal off macOS. The shell keeps the Ctrl chord, and the action is
   *  not lifted onto Ctrl+Shift, so a binding of its own there (⌃⇧N, New Terminal On…) keeps
   *  it. */
  terminal?: false;
  /** The command palette lists the action under this group name while `available` allows it.
   *  Unset, the palette does not list it (a dashboard command lists by its own `command`). */
  palette?: string;
  /** The palette row's text, read as the palette opens, when it names what the action acts on;
   *  unset, the row reads `label`. */
  paletteLabel?: () => string;
  /** A slot dashboard's declared command (the dynamic layer). */
  command?: DashboardCommandInfo;
  /** Checked by the dispatch gate: whether the action may fire now. */
  available?: () => boolean;
  /** Why the action can't act where focus is now, or undefined when it can: one sentence. While
   *  it says why, the action is left out of ⌘K and the menus and doesn't run, and its key shows
   *  the sentence instead of doing nothing. */
  unavailableReason?: () => string | undefined;
  /** Why the action does nothing in this layout (the bottom slot's full-screen toggle), or undefined
   *  when it acts: one sentence that says what to do instead. With a reason, Settings → Shortcuts
   *  leaves it out, its chord holds against no other action, and its native menu item, which
   *  stays in the menu, shows the reason when it fires. */
  unlisted?: () => string | undefined;
  /** Whether the action is gone for this session: true, it has no Go menu item and no Settings
   *  row (its `available` should say false too). Unset, it shows. */
  hidden?: () => boolean;
  /** The OS capability the action needs. With it off the action never fires, holds no chord and
   *  has no Settings row. */
  capability?: CapabilityKey;
  /** Which window a native menu click on this action acts in, when a satellite is focused:
   *  `main` (the default) forwards it to `main`; `focused` runs it in the satellite
   *  (`src/shared/windows/menu-listener.ts`). */
  windowScope?: "focused" | "main";
  /** How a satellite runs a `focused` action itself: `done` when it handled it (or has nothing
   *  to do), `forward` to show `main` and run it there. A `focused` action without one forwards
   *  (`src/shared/windows/menu-listener.ts`). `run` is the action's own `run`, for a runner that
   *  runs it in the window. */
  satellite?: (ctx: SatelliteRunContext, run: () => void) => "done" | "forward";
  run: () => void;
}

/** What a satellite hands an action's `satellite` runner. */
export interface SatelliteRunContext {
  /** The satellite's window label. */
  label: string;
  /** What the satellite shows: `tab` (one tab), `empty`, `shell` (a workspace or group), or a
   *  kind a later story adds. */
  kind: string;
}

/** What the registry knows of a dashboard command beyond its `ShortcutAction` shape. */
export interface DashboardCommandInfo {
  /** `dashboardRefKey` of the owning dashboard; the action id is `<dashboard>/<id>`. */
  dashboard: string;
  dashboardTitle: string;
  /** The dashboard's scope: team-safe keeps a private dashboard's commands for humans. */
  dashboardScope: "built-in" | "team" | "private";
  icon?: string;
  /** The manifest suggests keeping agents off this command. */
  humanOnly: boolean;
  /** In the dashboard's current `commands.register` set. */
  active: boolean;
}

/** ⌘J's name: the last-used pin's overlay with the tiles flag on, else the right pane. */
const rightPaneKeyLabel = () =>
  inRightSlot() ? "Toggle Right Area" : tileKeysOn() ? "Toggle Right Bar" : "Toggle Right Pane";

/** ⌘⇧L's name: Arrange ▾'s cycle with the tiles flag on, else the terminal layout's. */
/** The nav tab chords, in LEFT_NAV_VIEWS order: ⌥⌘X Context, ⌥⌘I Agents, ⌥⌘S Workspaces. */
const NAV_VIEW_KEYS = ["X", "I", "S"] as const;
const navViewActionId = (view: LeftNavView) => `nav.show-${view}`;

const cycleLayoutLabel = () => (tileKeysOn() ? "Cycle Tile Arrangement" : "Cycle Terminal Layout");

const shortcutActions: readonly ShortcutAction[] = [
  {
    id: "settings.open",
    label: "Open Settings",
    menuPath: ["File", "Open Settings"],
    defaultKeystroke: "CmdOrCtrl+,",
    scope: "global",
    windowScope: "main",
    run: () => {
      openAppSettings("general");
    },
  },
  // SW-UX (app-flow redesign): open the management surfaces (now virtual tabs) from
  // the keyboard + the native Go menu. `run` uses a dynamic import so the registry
  // (loaded very early) never pulls the heavy tab bodies into its static graph —
  // the tab module loads on first open. With no team they open in the no-team tab host.
  {
    id: "nav.open-machines",
    label: "Open Machines",
    menuPath: ["Go", "Machines"],
    defaultKeystroke: "CmdOrCtrl+Alt+C",
    scope: "global",
    windowScope: "main",
    run: () => void import("@/features/shell/machines-virtual-tab").then((m) => m.openMachines()),
  },
  {
    id: "nav.open-source-repos",
    label: "Open Source Repos",
    menuPath: ["Go", "Source Repos"],
    defaultKeystroke: "CmdOrCtrl+Alt+R",
    scope: "global",
    windowScope: "main",
    run: () =>
      void import("@/features/dashboard/source-repos-virtual-tab").then((m) =>
        m.openSourceRepos("list"),
      ),
  },
  {
    id: "nav.open-teams",
    label: "Open Teams",
    menuPath: ["Go", "Teams"],
    defaultKeystroke: "CmdOrCtrl+Alt+T",
    scope: "global",
    windowScope: "main",
    // With tiles on the context repo is the only switch: no team entry point, so the chord does
    // nothing, and neither the Go menu nor Settings lists it.
    available: () => !tileKeysOn(),
    hidden: tileKeysOn,
    run: () =>
      void import("@/features/shell/manage-teams-virtual-tab").then((m) => m.openManageTeams()),
  },
  {
    id: "nav.open-workspaces",
    label: "Open context repos",
    menuPath: ["Go", "Context Repos"],
    defaultKeystroke: "CmdOrCtrl+Alt+W",
    scope: "global",
    windowScope: "main",
    run: () => void import("@/features/org/lib/open-workspaces").then((m) => m.openWorkspaces()),
  },
  // SW-EW-33: `nav.switch-workspace` (Cmd+Shift+P) retired. It was a narrower,
  // older duplicate of the workspace palette (which lists open AND openable
  // stories), and carried a vestigial "Attach source repo" CTA. This palette is
  // now the single workspace open/switch path; Cmd+Shift+P is freed.
  {
    // SW-EW-33: the single workspace open/switch palette (was a local
    // team-view keydown handler; promoted to the registry so it's discoverable
    // + rebindable). `team` scope so it works in the empty/minimized state too
    // (open a workspace when none are focused). The active team's
    // `TeamWorkspaceView` renders the dialog off `ui-store.workspacePaletteOpen`.
    // SW-FX-49: bound to ⌘K (was ⌘⇧K) — ⌘K is the near-universal quick-switch
    // key and the deliberate counterpart to ⌘P's file peek (which no longer
    // opens a workspace as a side-effect). User-rebindable in Settings.
    id: "nav.open-workspace",
    label: "Open Workspace",
    menuPath: ["Go", "Open Workspace"],
    defaultKeystroke: "CmdOrCtrl+K",
    scope: "team",
    windowScope: "main",
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      useUiStore.getState().setWorkspacePaletteOpen(true);
    },
  },
  {
    // The file quick-open (Cmd+P): the file palette for the whole app, terminal
    // included. In the registry so a dashboard command wanting Cmd+P is an ordinary
    // conflict, and frames reach it like any other chord.
    id: "nav.quick-open",
    label: "Quick Open File",
    menuPath: ["Go", "Quick Open File"],
    defaultKeystroke: "CmdOrCtrl+P",
    scope: "team",
    windowScope: "main",
    macCmdOnly: true,
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      useUiStore.getState().setFileQuickOpenOpen(true);
    },
  },
  {
    // ⌥⌘N: the Context header's + New menu, as a click on its +. Only the team's tree has one, so
    // it is team-scoped to the main window; with no header drawn the ask is dropped.
    id: "nav.new-in-context",
    label: "New in Context",
    defaultKeystroke: "CmdOrCtrl+Alt+N",
    scope: "team",
    windowScope: "main",
    macCmdOnly: true,
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      requestNewMenu(teamKey);
    },
  },
  {
    // SW-SN-3: the note quick-switcher (Cmd+O) — the keyboard accelerator over
    // the SN-2 browse rail's list (a second door, not the spine). `team` scope
    // (notes are global per-install, but the dialog only mounts in the active
    // team's view, mirroring the workspace palette above). Flips the global
    // `noteSwitcherOpen` flag; the active `TeamWorkspaceView` renders the dialog.
    id: "nav.open-note-switcher",
    label: "Open Note Switcher",
    menuPath: ["Go", "Open Note Switcher"],
    defaultKeystroke: "CmdOrCtrl+O",
    scope: "team",
    windowScope: "main",
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      useUiStore.getState().setNoteSwitcherOpen(true);
    },
  },
  {
    id: "nav.goto-heading",
    label: "Go to Heading",
    menuPath: ["Go", "Go to Heading"],
    defaultKeystroke: "CmdOrCtrl+Shift+O",
    scope: "team",
    windowScope: "main",
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      const { dashboard } = resolveSlot("right-pane", { surface: "notes" });
      if (dashboard?.dashboardRef) {
        runDashboardCommand(
          dashboardCommandActionId(dashboardRefKey(dashboard.dashboardRef), "goto-heading"),
        );
        return;
      }
      useUiStore.getState().setHeadingJumpOpen(true);
    },
  },
  {
    // SW-HB-6: the ⌘⇧P command palette over local objects (teams / source repos /
    // epic-files) + setup actions. `global` scope — unlike the team-scoped
    // workspace/note palettes, this must open from the Home Base hub too (no
    // active team required), so it flips the global `commandPaletteOpen` flag with
    // NO team gate. Mounted app-globally in `App.tsx` (`CommandPaletteMount`),
    // not in `TeamWorkspaceView`.
    // Keystroke: ⌘⇧P — the near-universal "command palette" chord (VS Code),
    // freed when SW-EW-33 retired `nav.switch-workspace`. NOT ⌘K: SW-FX-49
    // re-bound the workspace open/switch palette to ⌘K, so the two are
    // deliberately split — ⌘K = switch workspace (intra-team), ⌘⇧P = run a
    // command / jump across the org.
    id: "nav.open-command-palette",
    label: "Command Palette",
    menuPath: ["Go", "Command Palette"],
    defaultKeystroke: "CmdOrCtrl+Shift+P",
    scope: "global",
    windowScope: "main",
    run: () => {
      useUiStore.getState().setCommandPaletteOpen(true);
    },
  },
  {
    // SW-LNS-1: focus the left-nav search bar at the top of the pipeline nav.
    // `Cmd+Shift+F` reads as "find in files" (VS Code chord) — a natural
    // sibling of `Cmd+F` (viewer / terminal find within the active surface)
    // and distinct from `Cmd+P` (file quick-open palette). `team` scope so
    // it fires whenever a team is open; the request flows through the
    // `leftNavSearchFocusNonce` ui-store counter the active team's nav
    // subscribes to.
    id: "nav.focus-left-search",
    label: "Focus Nav Search",
    menuPath: ["Go", "Focus Nav Search"],
    defaultKeystroke: "CmdOrCtrl+Shift+F",
    scope: "team",
    windowScope: "main",
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      useUiStore.getState().requestFocusLeftNavSearch();
    },
  },
  {
    id: "nav.switch-org",
    label: "Switch Context Repo",
    menuPath: ["Go", "Switch Context Repo"],
    // SW-SN-6: rebound from Cmd+Shift+O → Cmd+Shift+G to free the VS-Code-style
    // "Go to Symbol" chord for `nav.goto-heading` (EXPERIENCE.md spec). Org-switch
    // is the rarer keyboard action and stays reachable via its UI; both defaults
    // are user-rebindable in Settings → Shortcuts.
    defaultKeystroke: "CmdOrCtrl+Shift+G",
    scope: "global",
    windowScope: "main",
    run: () => {
      // SW-OC-28: opens the identity menu at its Context repo section. Always
      // opens — even with 1 context repo the section ends with Connect / Create.
      useUiStore.getState().toggleOrgSwitcher();
    },
  },
  {
    // Back and forward over the teams and workspaces the user switched between (not the file
    // history, which stays on the mouse's back and forward buttons). ⌘ only on macOS: ⌃[ is
    // Escape in a terminal. With keyboard focus in a tile, ⌘[ and ⌘] step its group's tabs as
    // ⇧⌘[ and ⇧⌘] do; a text editor keeps them for outdent and indent (`editorOwnsShortcut`).
    id: "nav.context-back",
    label: "Back",
    menuPath: ["Go", "Back"],
    get defaultKeystroke() {
      return isMac() ? "CmdOrCtrl+[" : "Alt+ArrowLeft";
    },
    scope: "global",
    windowScope: "focused",
    satellite: stepTabsInShellTile,
    macCmdOnly: true,
    run: () => {
      if (backForwardStepTabs()) cycleTabs("prev");
      else contextBack();
    },
  },
  {
    id: "nav.context-forward",
    label: "Forward",
    menuPath: ["Go", "Forward"],
    get defaultKeystroke() {
      return isMac() ? "CmdOrCtrl+]" : "Alt+ArrowRight";
    },
    scope: "global",
    windowScope: "focused",
    satellite: stepTabsInShellTile,
    macCmdOnly: true,
    run: () => {
      if (backForwardStepTabs()) cycleTabs("next");
      else contextForward();
    },
  },
  {
    // Help → CodeSense Help: the docs README as a tile tab (the docs are an app). No default key;
    // the palette lists it too.
    id: "help.docs",
    label: "CodeSense Help",
    menuPath: ["Help", "CodeSense Help"],
    defaultKeystroke: "",
    scope: "global",
    palette: "Help",
    windowScope: "main",
    run: () => {
      openCodesenseDocs();
    },
  },
  {
    id: "viewer.toggle-terminal",
    label: "Toggle Terminal",
    menuPath: ["View", "Toggle Terminal"],
    defaultKeystroke: "CmdOrCtrl+\\",
    scope: "team",
    windowScope: "main",
    // Shows and hides the bottom slot as it did the pane.
    palette: "View",
    run: () => {
      // The terminal layout is one for every team (D39), so this acts even in the empty
      // state (last workspace closed): it needs a team, not a focused workspace.
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      // A plain toggle from any focus: a shown CLI hides, a hidden one is revealed and
      // focused. Divider clicks use toggleTerminalWithFocus. While the right area fills the
      // window it gives the window back instead.
      toggleGlobalPane("bottom", teamKey);
    },
  },
  // A panel reads its mode while it is a workspace slot.
  panelModeAction("bottom", inBottomSlot),
  panelModeAction("right", inRightSlot),
  {
    id: "viewer.toggle-nav",
    label: "Toggle Sidebar",
    menuPath: ["View", "Toggle Sidebar"],
    defaultKeystroke: "CmdOrCtrl+B",
    scope: "team",
    windowScope: "main",
    run: () => {
      // SW-EW-35: the pipeline nav is a TEAM surface (navCollapsed is team-keyed
      // and the nav renders the team pipeline with no workspace open) — toggle it
      // in the empty state too. Gate on team presence, not a focused workspace.
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      // Shared with the nav-divider click (SW-FX-8) so they can't drift.
      toggleNavCollapsed(teamKey);
    },
  },
  ...LEFT_NAV_VIEWS.map(
    ({ id: view, label }, i): ShortcutAction => ({
      id: navViewActionId(view),
      label: `Show ${label} Tab`,
      menuPath: ["Go", `Show ${label} Tab`],
      defaultKeystroke: `CmdOrCtrl+Alt+${NAV_VIEW_KEYS[i]}`,
      scope: "team",
      windowScope: "main",
      // The three views exist with tiles on only.
      available: tileKeysOn,
      run: () => {
        const { teamKey } = getActiveWorkspaceContext();
        if (teamKey === NO_TEAM_SENTINEL) return;
        // The chord of the tab already showing collapses the nav, as ⌘B does.
        showNavViewOrCollapse(teamKey, view);
      },
    }),
  ),
  {
    id: "viewer.toggle-right-pane",
    // With the tiles flag on, ⌘J opens the last-used pin's overlay; the menu and the shortcuts
    // list name it for what it does once the flag is read.
    get label() {
      return rightPaneKeyLabel();
    },
    get menuPath() {
      return ["View", rightPaneKeyLabel()] as const;
    },
    // ⌘K lists it as the right area's toggle under the right slot, as ⌘\ is the bottom's.
    get palette() {
      return inRightSlot() ? "View" : undefined;
    },
    defaultKeystroke: "CmdOrCtrl+J",
    scope: "team",
    windowScope: "main",
    run: () => {
      // SW-EW-35 / SW-FX-33: the right pane (team-level) renders
      // without a focused workspace, so its toggle must work in the empty state
      // too. `rightPaneOpen` is global; gate only on team presence.
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      // Under the right slot it shows and hides the right area, as ⌘\ does the bottom.
      if (inRightSlot()) return toggleGlobalPane("right", teamKey);
      void tilesEnabled().then((on) =>
        on ? openLastPinOverlay() : toggleRightPaneWithFocus(teamKey),
      );
    },
  },
  {
    id: "viewer.toggle-pane-full-screen",
    label: "Toggle Pane Full Screen",
    menuPath: ["View", "Toggle Pane Full Screen"],
    defaultKeystroke: "",
    scope: "team",
    windowScope: "main",
    // It maximises a right pane panel: tiles have no right pane, and the right slot no right bar.
    // Gone either way: no menu item, no row, no chord.
    available: () => !tileKeysOn() && notRightSlot(),
    hidden: () => tileKeysOn() || inRightSlot(),
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      const panelId = activeRightPanePanel(teamKey);
      if (panelId) useViewerStore.getState().toggleMaximized(teamKey, panelId);
    },
  },
  {
    // The classic Agents dock (the agents list in the CLI column), back on screen: with tiles on
    // the bar that carried its Agents control is gone (D79), so the menu and the nav's Show in
    // dock are the ways back. There is no dock with the bottom slot on: gone then.
    id: "viewer.show-agents-dock",
    label: "Show Agents Dock",
    menuPath: ["View", "Show Agents Dock"],
    defaultKeystroke: "",
    scope: "team",
    windowScope: "main",
    available: () => !inBottomSlot(),
    hidden: inBottomSlot,
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      openAgentsDock(teamKey);
    },
  },
  {
    // SW-EW-35: full-screen / console toggle. Promoted from the hardcoded,
    // non-rebindable `Cmd+Shift+\` branch in `team-workspace-view` so it's
    // discoverable + rebindable, and its CLI-chrome tooltip can show the
    // keystroke. `toggleConsoleShared` flips console↔shared (it records
    // `lastTerminalMode` for both, so a manual round-trip would never leave
    // console — the store action is the correct single call).
    id: "viewer.toggle-console",
    label: "Toggle Console",
    menuPath: ["View", "Toggle Console"],
    defaultKeystroke: "CmdOrCtrl+Shift+\\",
    scope: "team",
    windowScope: "main",
    run: () => {
      // Console↔shared is a flip of the CLI's layout, one for every team; it works in the
      // empty state, like the terminal toggle above. Fixed to the bottom: the right area's
      // full screen is ⌥⌘J, whatever has focus.
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      toggleGlobalPaneFullscreen("bottom");
    },
  },
  {
    id: "viewer.toggle-right-full-screen",
    label: "Toggle Right Area Full Screen",
    defaultKeystroke: "CmdOrCtrl+Alt+J",
    scope: "team",
    windowScope: "main",
    // The right area exists under the right slot only.
    available: inRightSlot,
    palette: "View",
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      toggleGlobalPaneFullscreen("right");
    },
  },
  {
    // View → Dashboard: the focused story's dashboard (its workspace's story, else the active tab when
    // it is a story file). With no story in focus it says why in a toast, so the item is never silent.
    id: STORY_DASHBOARD_ACTION_ID,
    label: "Dashboard",
    menuPath: ["View", "Dashboard"],
    defaultKeystroke: "",
    // Global, so with no team open the item still fires and says there is no story in focus.
    scope: "global",
    windowScope: "main",
    run: () => {
      void openStoryDashboard(liveStoryDashboardDeps(getActiveWorkspaceContext()));
    },
  },
  {
    // SW-CW-7: cycle the split-terminal arrangement (columns → rows → grid →
    // columns) from the keyboard. Sits beside toggle-console — both are layout
    // flips that work whenever a team is open. `CmdOrCtrl+Shift+L` (L =
    // Layout) is not terminal input, so it needs no capture-phase intercept; the
    // bubble registry dispatch is enough. The store action inherits slot-targeting,
    // direction sync, custom-root reset and persistence, and the
    // on-screen CliLayoutControl glyph re-renders to the new preset for free.
    //
    // SW-EW-46 (D4): mode branch — when the expanded workspace is showing its
    // terminals as a grid, the same chord cycles that TAB-grid's preset (reusing
    // PRESET_RING) instead of the workspace mosaic. An expanded+zoomed workspace
    // leaves the mosaic with one filling tile and nothing to cycle, so retargeting
    // is unambiguous and keeps the muscle memory.
    //
    // With tiles on and two tiles or more it steps them through Arrange ▾'s layouts instead
    // (`cycleTileArrangement`), each press one undo step; a tab grid on screen keeps the
    // chord. `tilesArrangeLayout` is the rule, shared with the on-screen control.
    id: "viewer.cycle-foreground-layout",
    get label() {
      return cycleLayoutLabel();
    },
    get menuPath() {
      return ["View", cycleLayoutLabel()] as const;
    },
    defaultKeystroke: "CmdOrCtrl+Shift+L",
    scope: "team",
    windowScope: "main",
    unavailableReason: arrangeNotInRight,
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      const store = useViewerStore.getState();
      const gridWs = tabGridTargetId(store, teamKey);
      if (tilesArrangeLayout(store, teamKey)) {
        cycleTileArrangement(teamKey);
      } else if (gridWs) {
        store.cycleTabGridPreset(teamKey, gridWs);
      } else {
        store.cycleForegroundPreset(teamKey);
      }
    },
  },
  // SLW-TL-4: the Activity board's Dispatch action was retired — the dispatch-brief
  // form it opened is gone (§2.3: "Giving an agent work is NOT a form"), so the
  // shortcut is removed rather than left as a silent no-op. New work starts by opening
  // an agent's CLI (SLW-TL-7's need→action wiring).
  // SW-AV-5: J-ump to the next Activity row that needs you — cycle the YOU-OWE rows that
  // carry a live agent and drill each in turn (the "get to the agent that needs me" path).
  // Same mnemonic Alt+Shift band as the D/P/A/G cluster; the board publishes the closure
  // (`weft-jump-store`). Without the board it runs the same jump as ⌘⇧J.
  {
    id: "weft.jump-to-next-needs-you",
    label: "Jump to Next Needs-You",
    menuPath: ["Go", "Jump to Next Needs-You"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+J",
    scope: "team",
    windowScope: "main",
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      void import("@/features/weft/stores/weft-jump-store").then((m) => {
        const boardJump = m.useWeftJumpStore.getState().jumpToNextNeedsYou;
        if (boardJump) boardJump();
        else if (!jumpToWhatNeedsYou(teamKey))
          flashBlockedNavForWorkspace(getActiveWorkspaceContext().workspace?.id, "pulse");
      });
    },
  },
  // SW-EW-33: `viewer.toggle-workspace-panel` (Cmd+Shift+B) removed with the left
  // WorkspaceManagementPanel — the bottom tray has no collapse/toggle.
  // The one "take me to what needs me" chord: the focused tile's waiting question,
  // else the next tab needing you (permission / question / crash) across the team —
  // Hidden tabs and tray tiles restored — landing in its question banner or its
  // terminal. `team` scope, so it works with everything hidden. (The id keeps its
  // original name so saved rebinds carry over.)
  {
    id: "viewer.focus-tile-question",
    label: "Jump to What Needs You",
    menuPath: ["Go", "Jump to What Needs You"],
    defaultKeystroke: "CmdOrCtrl+Shift+J",
    scope: "team",
    windowScope: "main",
    macCmdOnly: true,
    run: () => {
      // The focused tile's question, or the next tab needing you: both are the CLI's.
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      if (!jumpToWhatNeedsYou(teamKey)) flashBlockedNavForWorkspace(workspace?.id, "pulse");
    },
  },
  // The id keeps its first name so saved rebinds carry over.
  {
    id: "viewer.toggle-story-hud-size",
    label: "Open Story in Viewer",
    menuPath: ["View", "Open Story in Viewer"],
    defaultKeystroke: "CmdOrCtrl+Shift+U",
    scope: "workspace",
    tiles: true,
    windowScope: "main",
    run: () => {
      if (storyKeyOnFocusedAgentTile()) return;
      const { teamKey, workspace } = getActiveWorkspaceContext();
      const doc = storyDocOf(workspace);
      if (!workspace || !doc) return flashBlockedNavForWorkspace(workspace?.id, "pulse");
      useViewerStore.getState().openStoryDocForTeam(teamKey, doc);
    },
  },
  {
    id: "viewer.toggle-source-diff",
    label: "Toggle Source Diff",
    menuPath: ["View", "Toggle Source Diff"],
    defaultKeystroke: "CmdOrCtrl+Shift+D",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      // Show/hide the FOCUSED tile's ACTIVE TAB's source-diff review overlay
      // (per-tab visibility). Resolves the active tab's sessionId via the live
      // terminal projection; without an active tab (idle tile) the hotkey is
      // inert.
      const { teamKey, workspace } = getActiveWorkspaceContext();
      // SW-VE-12: source-diff tracks `diffCapable` (root/story/generic) —
      // `epic`/`git-sync` cwd dirs are inside their own git parent (the
      // context repo) but a diff of the enclosing repo in those tabs is
      // misleading, so the hotkey (like the icon) stays off there.
      if (!workspace || !getKindCapabilities(workspace.kind).diffCapable) return;
      const activeTabId = selectActiveTerminalTab(useViewerStore.getState(), teamKey, workspace.id);
      if (!activeTabId) return;
      useViewerStore.getState().toggleSourceDiffShown({
        sessionId: activeTabId,
        workspaceId: workspace.id,
        teamKey,
      });
    },
  },
  {
    id: "viewer.toggle-code-editor",
    label: "Toggle Code Editor",
    menuPath: ["View", "Toggle Code Editor"],
    defaultKeystroke: "CmdOrCtrl+Shift+C",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      // Toggle the FOCUSED tile's ACTIVE TAB's worktree code editor — opening
      // resumes the tile's remembered file (`worktreeEditorFile[workspaceId]`,
      // per-workspace session memory). Same per-tab scoping as source diff.
      const { teamKey, workspace } = getActiveWorkspaceContext();
      // SW-VE-12: code-editor fires on every folder-rooted kind (every live
      // kind qualifies for `sourceCapable`) — editor renders against the
      // tab's cwd whether or not the cwd is a git working tree.
      if (!workspace || !getKindCapabilities(workspace.kind).sourceCapable) return;
      const activeTabId = selectActiveTerminalTab(useViewerStore.getState(), teamKey, workspace.id);
      if (!activeTabId) return;
      useViewerStore.getState().toggleWorktreeEditorOpen({
        sessionId: activeTabId,
        workspaceId: workspace.id,
        teamKey,
      });
    },
  },
  {
    // Flip the FOCUSED tile's ACTIVE TAB between its chat and its CLI. Per-session scoping
    // via `agent-inbox-rail-store`; the blocked-key cue when no agent tab is there to flip. ⌘ only
    // on macOS: ⌃I is Tab to a shell. A team key, as an agent tile needs no focused workspace; a
    // workspace or group window flips its own tiles.
    id: "viewer.toggle-agent-inbox",
    label: "Toggle Agent Inbox",
    menuPath: ["View", "Toggle Agent Inbox"],
    defaultKeystroke: "CmdOrCtrl+I",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    macCmdOnly: true,
    run: () => {
      if (flipFocusedAgentTile()) return;
      // The workspace whose tile holds the keyboard when a slot area shows it, else the active one.
      const { teamKey, workspace: active } = getActiveWorkspaceContext();
      const workspace = keyboardWorkspaceOf(teamKey) ?? active;
      if (!workspace) return;
      const activeTabId = selectActiveTerminalTab(useViewerStore.getState(), teamKey, workspace.id);
      if (!activeTabId) return flashBlockedNavForWorkspace(workspace.id, "pulse");
      // An ended agent's tab flips to its chat's history, as its Chat | CLI switch does.
      const running = isRunningAgent(useAgentStateStore.getState(), activeTabId);
      const ended =
        !running &&
        (useAgentListProjectionStore
          .getState()
          .sessions?.some((r) => r.sessionId === activeTabId && isFleetAgent(r)) ??
          false);
      if (!running && !ended) return flashBlockedNavForWorkspace(workspace.id, "pulse");
      flipAgentView(activeTabId, { ended });
    },
  },
  {
    // The focused workspace's party chat. With tiles on it opens the room's Party tab, as the
    // header's Party button does, or says why it can't; with tiles off it opens the active agent
    // tab's group pane. No `capability`: that would unbind the chord.
    id: "viewer.open-group-chat",
    label: "Party chat",
    defaultKeystroke: "CmdOrCtrl+Alt+G",
    scope: "workspace",
    windowScope: "main",
    macCmdOnly: true,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      if (tileKeysOn()) {
        openPartyChat(teamKey, workspace);
        return;
      }
      const session = selectActiveTerminalTab(useViewerStore.getState(), teamKey, workspace.id);
      if (session) useAgentInboxRailStore.getState().openGroup(session);
    },
  },
  {
    // Keep the persisted shortcut id while opening the Inbox pane. With tiles off the item sits
    // in View's Panels submenu; tiles have no Panels submenu, so no menu path.
    id: "viewer.toggle-inbox-rollup",
    label: "Inbox",
    // With tiles on, View → Chat: a native item, so its key reaches it from a Browser page too,
    // whose view keeps plain ⌘ chords from the window's own listeners.
    get menuPath() {
      return tileKeysOn() ? (["View", "Chat"] as const) : (["View", "Panels → Inbox"] as const);
    },
    defaultKeystroke: "CmdOrCtrl+Shift+I",
    scope: "team",
    windowScope: "main",
    // ⌘ only on macOS, like ⌘I: ⌃⇧I reaches a shell as Tab.
    macCmdOnly: true,
    // With the tiles flag on, the Inbox wherever it is: a pin, a tile or the title bar's count.
    run: () =>
      void tilesEnabled().then((on) =>
        on
          ? openInboxWherever(getActiveWorkspaceContext().teamKey)
          : revealSlot("right-pane", { surface: "inbox" }),
      ),
  },
  {
    id: "viewer.toggle-terminal-zoom",
    label: "Expand In / Out",
    menuPath: ["View", "Expand In / Out"],
    defaultKeystroke: "CmdOrCtrl+Shift+M",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      // Focus in the file area expands the area over main's row, or restores it.
      if (isFocusInFileArea() && toggleFileAreaExpanded()) return;
      // With tiles on, the tile group holding the focus expands over its area, or restores:
      // the group header's box, from the key (nothing is saved). It never runs the old cycle.
      if (tileKeysOn()) {
        toggleFocusedGroupExpand();
        return;
      }
      // Tiles off, today's cycle: the workspace view → Expanded → Expanded · all tabs, and back.
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      if (!stepExpand(teamKey)) flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  {
    id: "viewer.cycle-workspace-next",
    label: "Cycle Story Workspace Next",
    menuPath: ["Go", "Cycle Story Workspace Next"],
    defaultKeystroke: "CmdOrCtrl+Alt+]",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      let moved = false;
      recordContextChange("nav", () => {
        moved = useViewerStore.getState().cycleWorkspace(teamKey, "next");
      });
      if (moved) focusActiveWorkspaceTerminal(teamKey);
      else flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  {
    id: "viewer.cycle-workspace-prev",
    label: "Cycle Story Workspace Prev",
    menuPath: ["Go", "Cycle Story Workspace Prev"],
    defaultKeystroke: "CmdOrCtrl+Alt+[",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      let moved = false;
      recordContextChange("nav", () => {
        moved = useViewerStore.getState().cycleWorkspace(teamKey, "prev");
      });
      if (moved) focusActiveWorkspaceTerminal(teamKey);
      else flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  // OC-7: cycle the active workspace's terminal TABS — the fifth keyboard-nav
  // axis (workspace / epic / tab / pane / jump-flip), completing keyboard nav.
  // Bracket family: workspace = Cmd+Alt+[/], epic = Cmd+Alt+Shift+[/], tab =
  // Cmd+Shift+[/] (Alt distinguishes the axes). Bracket combos leak into the PTY
  // as shell word-nav escapes, so these are caught at capture phase
  // (use-workspace-cycle-intercept) via this entry's run() delegate. run() cycles
  // the tab then re-focuses the newly-active tab's terminal (the tab-bar click
  // re-focuses too) so keystrokes land in the now-visible PTY, not the old one.
  {
    id: "viewer.cycle-terminal-tab-next",
    label: "Cycle Terminal Tab Next",
    menuPath: ["Go", "Cycle Terminal Tab Next"],
    defaultKeystroke: "CmdOrCtrl+Shift+]",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => cycleTabs("next"),
  },
  {
    id: "viewer.cycle-terminal-tab-prev",
    label: "Cycle Terminal Tab Prev",
    menuPath: ["Go", "Cycle Terminal Tab Prev"],
    defaultKeystroke: "CmdOrCtrl+Shift+[",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => cycleTabs("prev"),
  },
  // OC-6: previous/next EPIC in grouped tray mode — the epic-group axis (the
  // workspace-cycle above stays WITHIN a rail; these move BETWEEN rails). The
  // Shift sibling of the workspace-cycle chord, conflict-free against the known
  // bindings. Both restore the target epic's MRU workspace + focus its terminal
  // through the shared `navigateEpicRail` → `activateAndFocusTrayWorkspace`
  // coordinator (no second focus path). Bracket combos leak into the PTY, so
  // these are ALSO caught at capture phase (use-workspace-cycle-intercept) via
  // this entry's run() delegate — the registry stays the single command home.
  {
    id: "viewer.cycle-epic-next",
    label: "Cycle Epic Group Next",
    menuPath: ["Go", "Cycle Epic Group Next"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+]",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      if (!navigateEpicRail(teamKey, "next")) flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  {
    id: "viewer.cycle-epic-prev",
    label: "Cycle Epic Group Prev",
    menuPath: ["Go", "Cycle Epic Group Prev"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+[",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      if (!navigateEpicRail(teamKey, "prev")) flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  // SW-EW-33: directional pane focus (Cmd+Opt+arrows) — tmux/i3-style move-focus
  // by direction across the mosaic. Geometric (any nested-split arrangement, not
  // just a grid); focus-only (no layout change). Arrows are core terminal input,
  // so these are ALSO caught at capture phase (use-workspace-cycle-intercept)
  // before xterm — this registry entry is the bubble/non-terminal + discoverable
  // + rebindable path.
  ...FOCUS_PANE_DIRECTIONS.map(
    ({ dir, arrow, label }): ShortcutAction => ({
      id: focusPaneActionId(dir),
      label: `Focus Pane ${label}`,
      menuPath: ["Go", `Focus Pane ${label}`],
      defaultKeystroke: `CmdOrCtrl+Alt+${arrow}`,
      scope: "workspace",
      tiles: true,
      windowScope: "focused",
      satellite: shellRunsHere,
      run: () => {
        // With tiles on, focus moves between the tiles.
        if (focusTileToward(dir)) return;
        const { teamKey, workspace } = getActiveWorkspaceContext();
        if (!workspace) return sayNoWorkspace();
        // SW-EW-46 (D6): the panes are the tab-grid CELLS when the expanded
        // workspace is gridded, else the workspace tiles (today). Same geometric
        // resolver either way — only the pane id + switch action differ.
        const { activePaneId, switchFn } = resolvePaneNav(teamKey, workspace.id);
        const moved = focusAdjacentPane(teamKey, activePaneId, dir as FocusDirection, switchFn);
        if (!moved) flashBlockedNavForWorkspace(activePaneId, `nudge-${dir}`);
      },
    }),
  ),
  // ⌥⇧⌘+arrow: the focused tile's shown tab joins the tile that way, or splits off into a tile
  // of its own. Tiles on only.
  ...FOCUS_PANE_DIRECTIONS.map(
    ({ dir, arrow, label }): ShortcutAction => ({
      id: moveTileTabActionId(dir),
      label: `Move Tab ${label}`,
      menuPath: ["Go", `Move Tab ${label}`],
      defaultKeystroke: `CmdOrCtrl+Alt+Shift+${arrow}`,
      scope: "team",
      windowScope: "focused",
      satellite: shellRunsHere,
      available: tileKeysOn,
      run: () => {
        moveFocusedTabToward(dir);
      },
    }),
  ),
  // ⌃⌥⌘+arrow: the focused tile group moves that way: up and down in its column, into the
  // next column, or off into a new one at the window's edge. Tiles on and macOS only, where ⌃
  // held with ⌘ is a chord.
  ...FOCUS_PANE_DIRECTIONS.map(
    ({ dir, arrow, label }): ShortcutAction => ({
      id: moveTileGroupActionId(dir),
      label: `Move Tile Group ${label}`,
      menuPath: ["Go", `Move Tile Group ${label}`],
      defaultKeystroke: `Ctrl+CmdOrCtrl+Alt+${arrow}`,
      scope: "team",
      windowScope: "focused",
      satellite: shellRunsHere,
      available: tileKeysOn,
      run: () => {
        moveFocusedGroupToward(dir);
      },
    }),
  ),
  // ⌃⌘+arrow: the focused tile group spans one band that way, like a table cell's colspan, or
  // gives back its last span the other way. Tiles on and macOS only, where ⌃ held with ⌘ is a
  // chord.
  ...FOCUS_PANE_DIRECTIONS.map(
    ({ dir, arrow, label }): ShortcutAction => ({
      id: spanTileGroupActionId(dir),
      label: `Span Tile Group ${label}`,
      menuPath: ["Go", `Span Tile Group ${label}`],
      defaultKeystroke: `Ctrl+CmdOrCtrl+${arrow}`,
      scope: "team",
      windowScope: "focused",
      satellite: shellRunsHere,
      available: tileKeysOn,
      run: () => {
        spanFocusedGroupToward(dir);
      },
    }),
  ),
  // ⌥⌘=: every tile evens out. Tiles on only.
  {
    id: "viewer.even-out-tiles",
    label: "Even Out Tile Sizes",
    menuPath: ["Go", "Even Out Tile Sizes"],
    defaultKeystroke: "CmdOrCtrl+Alt+=",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    unavailableReason: arrangeNotInRight,
    run: () => {
      evenOutTiles();
    },
  },
  // ⌃⇧⌘←/→: the focused tile spans its row, the tiles beside it hidden; ⌃⇧⌘↑/↓ its column.
  // Either arrow of an axis; again restores. Tiles on and macOS only.
  ...FULL_TILE_VIEWS.map(
    ({ id, arrow, label, mode }): ShortcutAction => ({
      id,
      label,
      menuPath: ["Go", label],
      defaultKeystroke: `Ctrl+CmdOrCtrl+Shift+${arrow}`,
      scope: "team",
      windowScope: "focused",
      satellite: shellRunsHere,
      available: tileKeysOn,
      run: () => {
        toggleTileExpand(undefined, undefined, mode);
      },
    }),
  ),
  // ⌥⇧⌘W: the focused tile closes, every tab in it, after one ask. Tiles on only.
  {
    id: "viewer.close-tile",
    label: "Close Tile",
    menuPath: ["Go", "Close Tile"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+W",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      closeFocusedTile();
    },
  },
  // ⌥⌘Z and ⌥⇧⌘Z: the team's last layout step undoes or redoes, by whoever made it. ⌘Z stays
  // the editor's and the terminal's. Tiles on only.
  {
    id: "viewer.undo-tile-layout",
    label: "Undo Layout Change",
    menuPath: ["Go", "Undo Layout Change"],
    defaultKeystroke: "CmdOrCtrl+Alt+Z",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      undoTileLayout();
    },
  },
  {
    id: "viewer.redo-tile-layout",
    label: "Redo Layout Change",
    menuPath: ["Go", "Redo Layout Change"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+Z",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      redoTileLayout();
    },
  },
  // F6 and ⇧F6: focus moves to the window's next or previous landmark (the kit's
  // `LANDMARK_ORDER`). Tiles on only; also caught at capture phase, so a terminal lets go of it.
  {
    id: "viewer.focus-landmark-next",
    label: "Focus Next Region",
    menuPath: ["View", "Next Region"],
    defaultKeystroke: "F6",
    scope: "team",
    available: tileKeysOn,
    // The regions of the window it is pressed in.
    windowScope: "focused",
    satellite: runsHere(() => focusLandmark(1)),
    run: () => {
      focusLandmark(1, landmarkOrder());
    },
  },
  {
    id: "viewer.focus-landmark-prev",
    label: "Focus Previous Region",
    menuPath: ["View", "Previous Region"],
    defaultKeystroke: "Shift+F6",
    scope: "team",
    available: tileKeysOn,
    // The regions of the window it is pressed in.
    windowScope: "focused",
    satellite: runsHere(() => focusLandmark(-1)),
    run: () => {
      focusLandmark(-1, landmarkOrder());
    },
  },
  // ⌥⇧⌘, and ⌥⇧⌘.: the focused tile's shown tab one place left or right in its bar.
  {
    id: "viewer.move-tab-earlier",
    label: "Move Tab Earlier in Bar",
    menuPath: ["Go", "Move Tab Earlier in Bar"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+,",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      shiftFocusedTab(-1);
    },
  },
  {
    id: "viewer.move-tab-later",
    label: "Move Tab Later in Bar",
    menuPath: ["Go", "Move Tab Later in Bar"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+.",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      shiftFocusedTab(1);
    },
  },
  {
    id: "viewer.jump-root-workspace",
    label: "Jump to Root Workspace",
    menuPath: ["Go", "Jump to Root Workspace"],
    defaultKeystroke: "CmdOrCtrl+0",
    scope: "workspace",
    windowScope: "main",
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      let moved = false;
      recordContextChange("nav", () => {
        moved = useViewerStore.getState().jumpToRootWorkspace(teamKey);
      });
      if (!moved) flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  {
    // Hide the active workspace into the tray — its terminals keep running.
    id: "viewer.close-workspace",
    label: "Hide Workspace",
    menuPath: ["Go", "Hide Workspace"],
    defaultKeystroke: "CmdOrCtrl+Shift+W",
    scope: "workspace",
    windowScope: "focused",
    satellite: closeWorkspaceInShell,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      // Cannot hide a root workspace — only stories close via this path — nor the Foreman's.
      if (parseRootWorkspaceId(workspace.id) !== null || isForemanWorkspaceId(workspace.id)) return;
      hideWorkspace(teamKey, workspace.id);
    },
  },
  {
    // End the active workspace — kills its terminals, asking in-app first when
    // anything is still running.
    id: "viewer.hard-close-workspace",
    label: "End Workspace",
    menuPath: ["Go", "End Workspace"],
    defaultKeystroke: "CmdOrCtrl+Shift+Backspace",
    scope: "workspace",
    windowScope: "focused",
    satellite: endWorkspaceInShell,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      // Roots and the Foreman workspace can't be ended (parity with Hide above).
      if (parseRootWorkspaceId(workspace.id) !== null || isForemanWorkspaceId(workspace.id)) return;
      void endWorkspace(teamKey, workspace.id);
    },
  },
  {
    id: "viewer.edit-file",
    label: "Edit File",
    menuPath: ["File", "Edit File"],
    defaultKeystroke: "CmdOrCtrl+E",
    // SW-VE-8: team-scoped so it works in the root viewer (not just a workspace
    // tile). The registry drives STORE state (it can't reach the view's edit
    // gate ref); the active team view honors the request through the SAME
    // edit-entry gate the ⌘E keydown used, so it no-ops on a read-only /
    // inherited / non-editable / already-editing file. Replaces the former
    // inline ⌘E keydown → now discoverable in Settings → Shortcuts + File menu
    // and user-rebindable (consistent with viewer.export-pdf, ⌘⇧E).
    scope: "team",
    windowScope: "main",
    run: () => {
      // Same team-resolution idiom as every other team-scoped action.
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      useViewerStore.getState().requestEditActiveFile(teamKey);
    },
  },
  {
    id: "viewer.export-pdf",
    label: "Export to PDF",
    menuPath: ["File", "Export to PDF"],
    defaultKeystroke: "CmdOrCtrl+Shift+E",
    scope: "workspace",
    tiles: true,
    windowScope: "main",
    capability: "pdf-export",
    run: () => {
      // Tiles on: a focused file tile exports its own file.
      if (exportFocusedFileTile()) return;
      const { teamKey, workspace, sourceRepoSlug, repoPath } = getActiveWorkspaceContext();
      if (!workspace) return sayNoWorkspace();
      // T.4 Phase 5: activeTab is team-keyed.
      const tab = useViewerStore.getState().activeTab[teamKey];
      if (!tab) return;
      if (!canExportToPdf(tab)) return;
      // T.6: resolve repo via the active workspace's synthetic `repoPath`
      // (the canonical `workspaceRepos` key); fall back to `sourceRepoSlug`
      // for legacy config-store entries that key by slug.
      const lookupKey = repoPath ?? sourceRepoSlug;
      if (!lookupKey) {
        toast.error("Couldn't export — workspace has no source repo");
        return;
      }
      const fromConfig = useConfigStore
        .getState()
        .repos.find((r) => samePath(r.repoPath, lookupKey));
      const fromWorkspace = useOrgStore.getState().workspaceRepos[lookupKey];
      const resolved = fromConfig ?? fromWorkspace;
      // Surface feedback on empty teamContentPath — the earlier silent
      // no-op left the user with no signal when Cmd+Shift+E did nothing on
      // a visible tab. The other PDF export sites (view, tab context menu)
      // toast on the same condition; matching here keeps the UX consistent
      // since the precondition isn't visually verifiable (unlike `!workspace`
      // or `!tab` above, which the user can see).
      if (resolved?.teamContentPath) {
        void exportViewerToPdf(tab, resolved.teamContentPath);
      } else {
        toast.error("Couldn't export — content not ready");
      }
    },
  },
  // SW-EW-33: positional jump `Cmd/Ctrl+1..9` → the Nth chip in the rendered
  // tray order (i3 `mod+N` / VS Code `Cmd+N` family, under the existing Cmd+0 =
  // root). The shared state-rule (minimized → replace, on-screen → focus) lives
  // in the store's `jumpToTrayIndex` → `activateTrayWorkspace`.
  ...Array.from({ length: JUMP_WORKSPACE_COUNT }, (_, i): ShortcutAction => {
    const n = i + 1;
    return {
      id: jumpWorkspaceActionId(n),
      label: `Jump to Workspace ${n}`,
      menuPath: ["Go", `Jump to Workspace ${n}`],
      defaultKeystroke: `CmdOrCtrl+${n}`,
      // ⌘ only on macOS: ⌃⌘N is no shortcut (the old layout keys), so it never jumps.
      macCmdOnly: true,
      // `team` (not `workspace`): must fire in the empty/minimized-roster state
      // (active = root:_no_repos sentinel, no focused workspace) to reopen a chip.
      scope: "team",
      windowScope: "focused",
      satellite: shellRunsHere,
      run: () => {
        // NB: guard on TEAM, not on an active workspace — the tray (and its
        // chips) exist even when nothing is focused (everything minimized →
        // active is the root:_no_repos sentinel). A `!workspace` guard here would
        // make Cmd+N a no-op in exactly the empty/minimized-roster state where
        // the user needs it to reopen a chip.
        const { teamKey, workspace } = getActiveWorkspaceContext();
        if (teamKey === NO_TEAM_SENTINEL) return;
        const store = useViewerStore.getState();
        let jumped = false;
        recordContextChange("nav", () => {
          jumped = store.jumpToTrayIndex(teamKey, i);
        });
        if (jumped) focusActiveWorkspaceTerminal(teamKey);
        // A blocked jump (already on that chip / out of range) flashes the active
        // tile; in the empty/minimized-roster state there is no tile to cue, so
        // the helper resolves nothing and the flash is a safe no-op.
        else flashBlockedNavForWorkspace(workspace?.id, "pulse");
      },
    };
  }),
  {
    // SW-EW-33: flip-to-last (recency 2-way toggle). The held-scan Ctrl+Tab MRU
    // is deferred (D10 — needs new keyboard infra); this single binding delivers
    // the dominant recency win with zero new infra.
    id: "viewer.flip-last-workspace",
    label: "Flip to Last Workspace",
    menuPath: ["Go", "Flip to Last Workspace"],
    defaultKeystroke: "CmdOrCtrl+Alt+;",
    // `team` scope (see jump-workspace-N): fires in the empty state too.
    scope: "team",
    windowScope: "main",
    run: () => {
      // Guard on TEAM, not active workspace (see jump-workspace-N above) — flip
      // must work from the empty/minimized-roster state too.
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      let moved = false;
      recordContextChange("nav", () => {
        moved = useViewerStore.getState().flipLastWorkspace(teamKey);
      });
      if (moved) focusActiveWorkspaceTerminal(teamKey);
      // Blocked flip (no distinct prior workspace) → cue the active tile; the
      // helper no-ops when the empty roster leaves nothing focused.
      else flashBlockedNavForWorkspace(workspace?.id, "pulse");
    },
  },
  // Keyboard verbs on terminal tabs. Each is a thin call into `terminal-tab-keys`.
  // All are Cmd chords (safe from the shell) except F2, and all are also caught at
  // capture phase inside the terminal area (use-workspace-cycle-intercept) so none
  // reaches the PTY. ⌘W stays the App-level close decision tree (Hide / End).
  {
    id: "viewer.new-terminal-tab",
    macCmdOnly: true,
    label: "New Terminal Tab",
    menuPath: ["File", "New Terminal Tab"],
    defaultKeystroke: "CmdOrCtrl+T",
    scope: "workspace",
    tiles: true,
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      // With tiles on and an agent tile focused, a new shell tab in that tile.
      if (newShellInFocusedAgentTile(teamKey)) return;
      // Tile groups alone: the focused tile takes the shell, as its + New tab's Terminal row.
      if (!workspace) return void (newShellInFocusedTile(teamKey) || sayNoWorkspace());
      newTerminalTab(teamKey, workspace.id);
    },
  },
  {
    // The quick ⌘T always opens on this Mac; choosing another machine (or an
    // agent launch there) is this deliberate verb.
    id: "viewer.new-terminal-on-machine",
    macCmdOnly: true,
    label: "New Terminal On…",
    menuPath: ["File", "New Terminal On…"],
    defaultKeystroke: "CmdOrCtrl+Shift+N",
    scope: "workspace",
    windowScope: "focused",
    satellite: forwardFromTabOrEmpty,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!workspace) return;
      requestNewWorkspaceTerminal(teamKey, workspace.id);
    },
  },
  {
    // ⌥⇧⌘N with tiles on: the focused tile's + New tab menu, as a click on its +.
    // Main window only: it has no `satellite` runner, so a satellite hands it to `main`; a shell
    // window has no tile host yet.
    id: "viewer.new-tile-tab",
    macCmdOnly: true,
    label: "New Tab in Tile",
    menuPath: ["File", "New Tab in Tile"],
    defaultKeystroke: "CmdOrCtrl+Alt+Shift+N",
    scope: "team",
    available: tileKeysOn,
    windowScope: "focused",
    run: () => {
      // A text field or code editor keeps its own key.
      if (isFocusInOtherEditor()) return;
      openFocusedTileNewTab(getActiveWorkspaceContext().teamKey);
    },
  },
  {
    // The tile tab menu's moves from the command palette, on the acting tile's shown tab: the
    // focused tile with tabs of its own, else the one focused before the palette took focus.
    // No default key, and off the native menu with the tile tab axis: the palette and the tab's
    // right-click menu hold them.
    id: "viewer.split-tile-tab-right",
    label: "Split Tab Right",
    menuPath: ["View", "Split Tab Right"],
    defaultKeystroke: "",
    scope: "team",
    palette: "Tiles",
    available: () => actingTabTileOf() !== null,
    windowScope: "focused",
    run: () => void splitActingTileTab("right", getActiveWorkspaceContext().teamKey),
  },
  {
    id: "viewer.split-tile-tab-down",
    label: "Split Tab Down",
    menuPath: ["View", "Split Tab Down"],
    defaultKeystroke: "",
    scope: "team",
    palette: "Tiles",
    available: () => actingTabTileOf() !== null,
    windowScope: "focused",
    run: () => void splitActingTileTab("down", getActiveWorkspaceContext().teamKey),
  },
  {
    // Opens the tab's own menu under it, where Move to ▸ lists the places it can go.
    id: "viewer.move-tile-tab-to",
    label: "Move Tab to…",
    menuPath: ["View", "Move Tab to…"],
    defaultKeystroke: "",
    scope: "team",
    palette: "Tiles",
    available: () => actingTabTileOf() !== null,
    windowScope: "focused",
    run: () => void openActingTileTabMenu(getActiveWorkspaceContext().teamKey),
  },
  {
    // The bottom area's workspace ▾, its picker focused on its Find field. Offered only while
    // the bottom is an area of its own (main's slot on) and a context repo is open.
    id: "viewer.change-bottom-workspace",
    label: "Bottom pane: change workspace…",
    menuPath: ["View", "Change Bottom Pane Workspace…"],
    defaultKeystroke: "",
    scope: "global",
    palette: "Tiles",
    available: () => areaSwitcherOffered(BOTTOM_AREA),
    windowScope: "main",
    run: () =>
      openAreaSwitcher(BOTTOM_AREA, () =>
        revealOrToggleTerminal(getActiveWorkspaceContext().teamKey),
      ),
  },
  {
    // The right area's workspace ▾, the same way: offered while right is an area (the right slot
    // on) and a context repo is open, shown or hidden.
    id: "viewer.change-right-workspace",
    label: "Right pane: change workspace…",
    menuPath: ["View", "Change Right Pane Workspace…"],
    defaultKeystroke: "",
    scope: "global",
    palette: "Tiles",
    available: () => areaSwitcherOffered(RIGHT_AREA),
    windowScope: "main",
    run: () => openAreaSwitcher(RIGHT_AREA, () => setRightAreaOpen(true)),
  },
  {
    // ⌥⌘\ with tiles on: the nav's selected file in a new tile right of the focused one, or
    // focused where it is when it is open already. With no file selected it does nothing.
    // Main window only: it has no `satellite` runner, so a satellite hands it to `main`.
    id: "viewer.open-to-the-side",
    macCmdOnly: true,
    label: "Open to the Side",
    menuPath: ["File", "Open to the Side"],
    defaultKeystroke: "CmdOrCtrl+Alt+\\",
    scope: "team",
    available: tileKeysOn,
    windowScope: "focused",
    run: () => void openNavFileToTheSide(getActiveWorkspaceContext().teamKey),
  },
  {
    // A new terminal beside the focused one, side by side, with the cursor in it.
    // ⌘D as in iTerm2 and Terminal: ⌃D stays the shell's EOF on macOS.
    id: "viewer.split-terminal",
    macCmdOnly: true,
    label: "Split Terminal",
    menuPath: ["View", "Split Terminal"],
    defaultKeystroke: "CmdOrCtrl+D",
    scope: "workspace",
    tiles: true,
    // The terminals of the window it is pressed in.
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      // A text field or code editor keeps its own ⌘D.
      if (isFocusInOtherEditor()) return;
      // With tiles on and a tile focused, a new shell in a new tile right of it, workspace or
      // none: the status line says when there is none to start it in.
      if (splitFocusedTileWithShell(teamKey)) return;
      if (!workspace) return sayNoWorkspace();
      if (!splitTerminal(teamKey)) flashBlockedNavForWorkspace(workspace.id, "pulse");
    },
  },
  {
    // Reopens the last Hidden tab on its live session, or opens a fresh shell for
    // the last Ended one. `team` scope: it can bring back a tab whose whole tile
    // is hidden in the tray, with nothing focused.
    id: "viewer.reopen-closed-tab",
    macCmdOnly: true,
    label: "Reopen Closed Tab",
    menuPath: ["File", "Reopen Closed Tab"],
    defaultKeystroke: "CmdOrCtrl+Shift+T",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      // With tiles on, what closed last comes back where it was: a file area tab in the area,
      // else what closed in this workspace or group.
      if (reopenFileAreaTab() || reopenLastClosed()) return;
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      if (!reopenClosedTab(teamKey)) flashBlockedNavForWorkspace(workspace?.id, "pulse");
    },
  },
  {
    // ⇧⌘S: the file area's shown tab goes to a workspace, picked from a list under its pill.
    id: "viewer.send-to-workspace",
    label: "Send to Workspace…",
    menuPath: ["View", "Send to Workspace…"],
    defaultKeystroke: "CmdOrCtrl+Shift+S",
    scope: "team",
    windowScope: "focused",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      requestSendList();
    },
  },
  {
    // ⌘N with tiles on: a new empty note, opened as its own tab in the Notes app.
    id: "viewer.new-note",
    label: "New Note",
    menuPath: ["View", "New Note"],
    defaultKeystroke: "CmdOrCtrl+N",
    // In a terminal off macOS, Ctrl+N is the shell's and ⌃⇧N stays New Terminal On….
    terminal: false,
    scope: "team",
    windowScope: "main",
    available: tileKeysOn,
    run: () => {
      const { teamKey } = getActiveWorkspaceContext();
      if (teamKey === NO_TEAM_SENTINEL) return;
      void tilesEnabled().then((on) => {
        if (on) void openNewNote(teamKey);
      });
    },
  },
  {
    // ⌥⌘B: hides the file area, keeping its tabs, or shows it again. With no workspace open there
    // is nothing beside it to give the room to, so it does nothing.
    id: "viewer.toggle-file-area",
    get label() {
      return fileAreaToggleLabel();
    },
    menuPath: ["View", "Hide File Area"],
    defaultKeystroke: "CmdOrCtrl+Alt+B",
    scope: "team",
    windowScope: "focused",
    palette: "View",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      toggleFileArea();
    },
  },
  {
    // Opens the focused file tile's Metadata band, or closes it: the ⋯ menu's Metadata row, by key.
    // The band's own × closes it too.
    id: "viewer.toggle-file-metadata",
    label: "Toggle File Metadata",
    defaultKeystroke: "CmdOrCtrl+Alt+P",
    scope: "team",
    windowScope: "focused",
    palette: "View",
    satellite: shellRunsHere,
    available: tileKeysOn,
    run: () => {
      toggleMetadataInFocusedFileTile();
    },
  },
  {
    // F2 on a focused tab pill. Not claimed from the terminal itself, where F2
    // belongs to the program running there (htop, mc, nano).
    id: "viewer.rename-terminal-tab",
    label: "Rename Terminal Tab",
    menuPath: ["View", "Rename Terminal Tab"],
    defaultKeystroke: "F2",
    scope: "team",
    // The tab focused in the window it is pressed in.
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      // With tiles on, a shell's, an agent's or a file's tile tab edits its name in place.
      if (renameFocusedTileTab()) return;
      renameFocusedTab();
    },
  },
  {
    // ⌘F in the terminal area finds in that terminal; anywhere else the viewer's
    // own ⌘F (doc find, pipeline search, editor search) keeps it.
    id: "viewer.find-in-terminal",
    macCmdOnly: true,
    label: "Find in Terminal",
    menuPath: ["View", "Find in Terminal"],
    defaultKeystroke: "CmdOrCtrl+F",
    scope: "workspace",
    tiles: true,
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      findInFocusedTerminal(getActiveWorkspaceContext().teamKey);
    },
  },
  {
    id: "viewer.clear-terminal",
    macCmdOnly: true,
    label: "Clear Terminal",
    menuPath: ["View", "Clear Terminal"],
    defaultKeystroke: "CmdOrCtrl+Shift+K",
    scope: "workspace",
    tiles: true,
    windowScope: "focused",
    satellite: shellRunsHere,
    run: () => {
      const { teamKey, workspace } = getActiveWorkspaceContext();
      if (!clearFocusedTerminal(teamKey)) flashBlockedNavForWorkspace(workspace?.id, "pulse");
    },
  },
  // ⌘⌥1..9 → the focused tile's tab N (9 = last). ⌘1..9 stays the workspace jump.
  // Not ⌃1..9: `CmdOrCtrl` also matches Ctrl, so ⌃N is already the workspace
  // jump, and Ctrl+2..8 are live control characters in the shell.
  ...Array.from({ length: JUMP_TERMINAL_TAB_COUNT }, (_, i): ShortcutAction => {
    const n = i + 1;
    return {
      id: jumpTerminalTabActionId(n),
      macCmdOnly: true,
      label: n === 9 ? "Jump to Last Terminal Tab" : `Jump to Terminal Tab ${n}`,
      menuPath: ["Go", n === 9 ? "Jump to Last Terminal Tab" : `Jump to Terminal Tab ${n}`],
      defaultKeystroke: `CmdOrCtrl+Alt+${n}`,
      scope: "team",
      windowScope: "focused",
      satellite: shellRunsHere,
      run: () => {
        // With tiles on, the focused tile's tab N.
        if (pickFocusedTab(n)) return;
        const { teamKey, workspace } = getActiveWorkspaceContext();
        if (!workspace) return;
        if (!jumpToTerminalTab(teamKey, n)) flashBlockedNavForWorkspace(workspace.id, "pulse");
      },
    };
  }),
  {
    // One-action agent launch: the default launch profile on the story in focus
    // (the focused story workspace, else the open story file) — the same action
    // as the first "Launch agent" item on a board card / nav row.
    id: "story.launch-agent",
    label: "Launch Agent on Story",
    menuPath: ["File", "Launch Agent on Story"],
    defaultKeystroke: "CmdOrCtrl+Shift+A",
    scope: "team",
    windowScope: "main",
    run: () => {
      // Loaded on demand: the launch module pulls in the dashboard launch spine.
      void import("@/features/story-launch/story-agent-launch")
        .then((m) => m.launchDefaultAgentForActiveStory())
        .catch((err: unknown) => toast.error(`Couldn't launch agent: ${String(err)}`));
    },
  },
  SHOW_MAIN_ACTION,
  NEXT_WINDOW_ACTION,
  MOVE_ITEM_TO_NEW_WINDOW_ACTION,
  MOVE_ITEM_TO_MAIN_ACTION,
  CLOSE_ITEM_ACTION,
];

// Every registry dispatch is an explicit keyboard/menu command, including
// rebound keys and native accelerators that never emit a document keydown.
/** An area's change workspace is offered while the area has a ▾ and a context repo is open. */
function areaSwitcherOffered(area: string): boolean {
  return hasAreaSwitcher(area) && teamKeyHasTeam(getActiveTeamKey());
}

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = shortcutActions.map((action) => {
  // A name or palette row that reads the tiles flag (⌘J's) stays a getter, not read here: a read at
  // import would ask for the flag before the app can answer. Only names stay getters: a default
  // key that is a getter (⌘[ and ⌘]'s) is read once here, as it always was.
  const named = ["label", "menuPath", "palette"] as const;
  const getters = named.filter((key) => Object.getOwnPropertyDescriptor(action, key)?.get);
  const values = Object.fromEntries(
    Object.keys(action)
      .filter((key) => !(getters as readonly string[]).includes(key))
      .map((key) => [key, action[key as keyof ShortcutAction]]),
  );
  const wrapped = {
    ...values,
    run: () => {
      beginContextNavigation();
      action.run();
    },
  } as ShortcutAction;
  for (const key of getters)
    Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(action, key)!);
  return wrapped;
});

/** A named keyboard-navigation axis: one dimension of CLI-workspace movement and
 *  the ordered commands that travel along it. */
export interface NavAxis {
  label: string;
  actionIds: readonly string[];
  /** False keeps the axis out of the native Go menu (Settings still lists it).
   *  For chords that act on whatever holds keyboard focus: a native accelerator
   *  would take the key before the page, so ⌘F could no longer reach doc find. */
  inNativeMenu?: boolean;
}

/** The keyboard-navigation axes, in the order a discoverable surface should show
 *  them. This is the single authoritative grouping over the nav commands in
 *  {@link SHORTCUT_ACTIONS}: the in-app shortcuts reference reads it so the axes
 *  can never drift from the registry (each id resolves its live, rebound key
 *  through the registry, not a copied string). Non-nav actions are intentionally
 *  absent — this describes movement, not the whole command set. */
export const NAV_AXES: readonly NavAxis[] = [
  {
    label: "Team History",
    actionIds: ["nav.context-back", "nav.context-forward"],
  },
  {
    label: "Nav Tab",
    actionIds: LEFT_NAV_VIEWS.map((v) => navViewActionId(v.id)),
    // Tiles on only, like the tile tab moves.
    inNativeMenu: false,
  },
  {
    label: "Story Workspace",
    actionIds: ["viewer.cycle-workspace-next", "viewer.cycle-workspace-prev"],
  },
  {
    label: "Terminal Tab",
    actionIds: ["viewer.cycle-terminal-tab-next", "viewer.cycle-terminal-tab-prev"],
  },
  {
    label: "Epic Group",
    actionIds: ["viewer.cycle-epic-next", "viewer.cycle-epic-prev"],
  },
  {
    label: "Pane Focus",
    actionIds: FOCUS_PANE_DIRECTIONS.map((d) => focusPaneActionId(d.dir)),
  },
  {
    label: "Tile Tab",
    actionIds: [
      ...FOCUS_PANE_DIRECTIONS.map((d) => moveTileTabActionId(d.dir)),
      "viewer.move-tab-earlier",
      "viewer.move-tab-later",
      "viewer.split-tile-tab-right",
      "viewer.split-tile-tab-down",
      "viewer.move-tile-tab-to",
    ],
    // Tiles on only: no native menu item to show with the flag off.
    inNativeMenu: false,
  },
  {
    label: "Tile Layout",
    actionIds: [
      ...FOCUS_PANE_DIRECTIONS.map((d) => moveTileGroupActionId(d.dir)),
      ...FOCUS_PANE_DIRECTIONS.map((d) => spanTileGroupActionId(d.dir)),
      "viewer.even-out-tiles",
      ...FULL_TILE_VIEWS.map((v) => v.id),
      "viewer.close-tile",
      "viewer.send-to-workspace",
      "viewer.undo-tile-layout",
      "viewer.redo-tile-layout",
    ],
    // Tiles on only, like the tile tab moves.
    inNativeMenu: false,
  },
  {
    label: "Region",
    actionIds: ["viewer.focus-landmark-next", "viewer.focus-landmark-prev"],
    // Tiles on only, like the tile tab moves.
    inNativeMenu: false,
  },
  {
    label: "Workspace Position",
    actionIds: [
      "viewer.jump-root-workspace",
      ...Array.from({ length: JUMP_WORKSPACE_COUNT }, (_, i) => jumpWorkspaceActionId(i + 1)),
    ],
  },
  {
    label: "Recent Workspace",
    actionIds: ["viewer.flip-last-workspace"],
  },
  {
    label: "Terminal Tab Actions",
    actionIds: [
      "viewer.new-terminal-tab",
      "viewer.new-terminal-on-machine",
      "viewer.new-tile-tab",
      "viewer.split-terminal",
      "viewer.reopen-closed-tab",
      "viewer.rename-terminal-tab",
      "viewer.find-in-terminal",
      "viewer.clear-terminal",
      ...Array.from({ length: JUMP_TERMINAL_TAB_COUNT }, (_, i) => jumpTerminalTabActionId(i + 1)),
    ],
    inNativeMenu: false,
  },
  // SW-UX (app-flow redesign): the management surfaces (virtual tabs) in the native
  // Go menu. Not a cycle-pair axis — each id is its own "open X" menu item.
  {
    label: "Management",
    actionIds: [
      "nav.open-workspaces",
      "nav.open-teams",
      "nav.open-machines",
      "nav.open-source-repos",
    ],
  },
];

/** The nine positional workspace jumps (`viewer.jump-workspace-1..9`). Omitted
 *  from the native Go menu — `Cmd+1..9` is a self-evident OS idiom — but kept in
 *  the Settings shortcuts reference. Derived from the same count + id format as
 *  the generated actions so the exclusion can't drift. */
const POSITIONAL_JUMP_IDS: ReadonlySet<string> = new Set(
  Array.from({ length: JUMP_WORKSPACE_COUNT }, (_, i) => jumpWorkspaceActionId(i + 1)),
);

/** One curated nav command surfaced in the native macOS Go menu. */
export interface NavMenuItem {
  id: string;
  /** The menu label, taken from the action's registry `menuPath`/`label`. */
  label: string;
}

/** The curated nav commands surfaced in the native macOS Go menu: every axis
 *  representative from {@link NAV_AXES} except the nine positional workspace
 *  jumps and the axes kept out of the menu (`inNativeMenu: false`). Derived from the axes — never hand-listed — so the menu can't drift
 *  from the registry; the frontend resolves each id's live accelerator at build
 *  time via `getEffectiveShortcut`, so no keystroke is duplicated here. */
export const NAV_MENU_ITEMS: readonly NavMenuItem[] = NAV_AXES.filter(
  (axis) => axis.inNativeMenu !== false,
).flatMap((axis) =>
  axis.actionIds
    .filter((id) => !POSITIONAL_JUMP_IDS.has(id))
    .map((id) => {
      const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
      return { id, label: action?.menuPath?.[1] ?? action?.label ?? id };
    }),
);

/**
 * The dynamic layer: slot dashboards' declared commands, set as a whole whenever the
 * profile, the pane listing or a dashboard's active set changes. One registry with
 * {@link SHORTCUT_ACTIONS}: every matcher, conflict check and list reads
 * {@link allShortcutActions}.
 */
export const useDynamicShortcutActions = create<{
  actions: readonly ShortcutAction[];
  all: readonly ShortcutAction[];
}>(() => ({ actions: [], all: SHORTCUT_ACTIONS }));

export function setDynamicShortcutActions(actions: readonly ShortcutAction[]): void {
  useDynamicShortcutActions.setState({ actions, all: [...SHORTCUT_ACTIONS, ...actions] });
}

/** Built-in actions, then slot dashboards' commands in slot order. */
export function allShortcutActions(): readonly ShortcutAction[] {
  return useDynamicShortcutActions.getState().all;
}

/** The namespaced id of a dashboard command. */
export const dashboardCommandActionId = (dashboard: string, id: string): string =>
  `${dashboard}/${id}`;

/** Whether an override key belongs to a dashboard command, installed or not, so it
 *  survives uninstall and reinstall. */
export const isDashboardCommandActionId = (id: string): boolean => id.startsWith("dashboard:");

/** Why an action has no chord. */
export type UnboundReason =
  /** The person removed it (an override of `""`), or another command took it. */
  | { kind: "cleared" }
  /** The dashboard declared no default. */
  | { kind: "none" }
  /** The default is a chord the OS or the app reserves. */
  | { kind: "reserved"; wanted: string; message: string }
  /** The default is taken: built-ins win, then the earlier dashboard. */
  | { kind: "conflict"; wanted: string; winner: string };

export interface ResolvedBinding {
  /** `""` when unbound. */
  keystroke: string;
  /** The chord the action answers to from a focused terminal; `""` when it has none there. */
  terminalKeystroke: string;
  unbound?: UnboundReason;
}

let resolvedCache: {
  shortcuts: Record<string, string>;
  actions: readonly ShortcutAction[];
  /** The terminal chords depend on the platform, which tests flip. */
  mac: boolean;
  /** An action whose capability is off holds no chord. */
  caps: ReturnType<typeof useConfigStore.getState>["platformCaps"];
  /** The actions that do nothing in this layout, which hold their chord against no other. */
  unlisted: string;
  bindings: Map<string, ResolvedBinding>;
} | null = null;

/**
 * Every action's effective chord under `shortcuts`. An override wins (`""` clears it).
 * A dashboard command without one gets its declared default unless that is reserved,
 * or already held by a built-in, an explicit override or an earlier dashboard command;
 * then it is unbound and Settings lists it under Conflicts. An action whose capability is off is
 * skipped: it binds nothing, so its chord is free and never reported as a conflict.
 */
export function resolveBindings(shortcuts: Record<string, string>): Map<string, ResolvedBinding> {
  const actions = allShortcutActions();
  const mac = isMac();
  const caps = useConfigStore.getState().platformCaps;
  const unlistedIds = unlistedActionIds(actions);
  const unlisted = [...unlistedIds].join(",");
  if (
    resolvedCache?.shortcuts === shortcuts &&
    resolvedCache.actions === actions &&
    resolvedCache.mac === mac &&
    resolvedCache.caps === caps &&
    resolvedCache.unlisted === unlisted
  )
    return resolvedCache.bindings;
  const drafts = new Map<string, Omit<ResolvedBinding, "terminalKeystroke">>();
  const owners = new Map<string, string>();
  const bind = (id: string, keystroke: string) => {
    drafts.set(id, { keystroke });
    // An action that does nothing here keeps its chord but takes it from no one.
    if (!owners.has(keystroke) && !unlistedIds.has(id)) owners.set(keystroke, id);
  };
  const defaults: ShortcutAction[] = [];
  for (const action of actions) {
    const override = shortcuts[action.id];
    if (action.capability && !capabilityOn(action.capability))
      drafts.set(action.id, { keystroke: "" });
    else if (override === "")
      drafts.set(action.id, {
        keystroke: "",
        unbound: { kind: "cleared" },
      });
    else if (override !== undefined) bind(action.id, override);
    else if (!action.command) bind(action.id, action.defaultKeystroke);
    else defaults.push(action);
  }
  for (const action of defaults) {
    const wanted = action.defaultKeystroke;
    const reserved = wanted ? isReservedForDashboardCommand(wanted) : null;
    const winner = owners.get(wanted);
    if (!wanted)
      drafts.set(action.id, {
        keystroke: "",
        unbound: { kind: "none" },
      });
    else if (reserved)
      drafts.set(action.id, {
        keystroke: "",
        unbound: { kind: "reserved", wanted, message: reserved.message },
      });
    else if (winner)
      drafts.set(action.id, {
        keystroke: "",
        unbound: { kind: "conflict", wanted, winner },
      });
    else bind(action.id, wanted);
  }
  const builtIns: string[] = [];
  const commands: string[] = [];
  for (const action of actions) {
    const bound = drafts.get(action.id)?.keystroke;
    // Off macOS, an action with no key in a terminal lifts onto nothing there.
    if (bound && (mac || action.terminal !== false))
      (action.command ? commands : builtIns).push(bound);
  }
  const bindings = new Map<string, ResolvedBinding>();
  for (const action of actions) {
    const draft = drafts.get(action.id)!;
    const terminalKeystroke =
      action.terminal === false && !mac
        ? ""
        : terminalChord(draft.keystroke, { builtIns, commands }, !!action.command);
    bindings.set(action.id, { ...draft, terminalKeystroke });
  }
  resolvedCache = { shortcuts, actions, mac, caps, unlisted, bindings };
  return bindings;
}

/** The registered action with this id, built-in or dashboard command. */
export function findShortcutAction(id: string): ShortcutAction | undefined {
  return allShortcutActions().find((a) => a.id === id);
}

/** How a person reads an action's name: a dashboard command names its dashboard. */
export function shortcutActionLabel(action: ShortcutAction): string {
  return action.command ? `${action.command.dashboardTitle} → ${action.label}` : action.label;
}

/** {@link shortcutActionLabel} by id; the id itself when nothing is registered under it. */
export function shortcutLabelById(id: string): string {
  const action = findShortcutAction(id);
  return action ? shortcutActionLabel(action) : id;
}

/** Find the action whose current keystroke conflicts with `keystroke`. */
export function findConflict(
  keystroke: string,
  shortcuts: Record<string, string>,
  forActionId: string,
): string | null {
  const unlisted = unlistedActionIds(allShortcutActions());
  for (const [id, binding] of resolveBindings(shortcuts)) {
    if (id !== forActionId && !unlisted.has(id) && binding.keystroke === keystroke) return id;
  }
  return null;
}

/** The actions that do nothing in this layout holding `keystroke`: a chord given to another action
 *  is released from them, so no hidden row keeps it. */
export function unlistedHoldersOf(
  keystroke: string,
  shortcuts: Record<string, string>,
  forActionId: string,
): string[] {
  const unlisted = unlistedActionIds(allShortcutActions());
  return [...resolveBindings(shortcuts)]
    .filter(([id, b]) => id !== forActionId && unlisted.has(id) && b.keystroke === keystroke)
    .map(([id]) => id);
}

function unlistedActionIds(actions: readonly ShortcutAction[]): Set<string> {
  return new Set(actions.filter((a) => a.unlisted?.()).map((a) => a.id));
}
