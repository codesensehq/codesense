// SPDX-License-Identifier: MIT
import { FileNavSlotHost } from "../slots/file-nav-slot-host";
import { DockSlotHost } from "../slots/dock-slot-host";
import { NO_WORKSPACE_LINE_PX, SlotFrame } from "../slots/slot-frame";
import { useSlotAreas } from "../slots/slot-areas";
import { WorkspaceSlot } from "../slots/workspace-slot";
import { resetFileAreaWidth, setFileAreaSplit } from "../file-area/file-area";
import { FileAreaHint } from "../file-area/file-area-hint";
import { FileAreaRegion } from "../file-area/file-area-region";
import { useTilesFlag } from "../lib/use-tiles-flag";
import { useAreaState } from "../slots/use-area-state";
import { createPortal } from "react-dom";
import {
  markSwitchRevealed,
  startSwitchProfile,
  useSwitchCommitMark,
} from "@/shared/lib/switch-profile";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";

import { useTeamRenderGate } from "@/app/hooks/use-team-render-gate";
import { TeamWorkspaceEmptyState } from "@/features/dashboard/components/team-workspace-empty-state";
import { followOlderNotesTile } from "@/features/notes/lib/notes-tile-migration";
import {
  resolveMainTreeSurfaces,
  teamPaneVisible,
} from "@/features/home-base/lib/home-base-routing";
import {
  RIGHT_PANE_RATIO_VAR,
  ScratchNoteWidthDivider,
} from "@/features/viewer/components/scratch-note-width-divider";
import { GlobalCli } from "@/features/viewer/components/global-cli";
import { SharedWorkspaceTray } from "@/features/viewer/components/shared-workspace-tray";
import {
  MAIN_FLOOR_PX,
  MAIN_FLOOR_VAR,
  SLOT_COLUMN_VAR,
  SLOT_FLOOR_PX,
  SLOT_FLOOR_VAR,
  SlotEdge,
  TERM_SPLIT_VAR,
  TerminalSplitDivider,
} from "@/features/viewer/components/terminal-split-divider";
import {
  useTerminalSplitRatio,
  useTerminalVisible,
} from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import {
  toggleRightPaneWithFocus,
  toggleTerminalWithFocus,
} from "@/features/viewer/lib/focus-cascade";
import { CliDragStaleContext } from "@/features/viewer/lib/cli-drag-scope";
import { registerRightPaneHost } from "@/features/viewer/lib/right-pane-host-registry";
import { unwrapDragWorkspaceId } from "@/features/viewer/lib/terminal-drag";
import {
  BOTTOM_AREA,
  isBottomSlot,
  isMainSlot,
  isConsoleLayout,
  isTerminalColumnShown,
  isTerminalSplitShown,
} from "@/features/viewer/lib/terminal-column";
import { registerTerminalSection } from "@/features/viewer/lib/terminal-section-registry";
import { dropWorkspace, takeTrayReorderIntent } from "@/features/viewer/lib/tray-reorder-drag";
import { WorkspaceDragGhost } from "@/features/viewer/components/workspace-drag-ghost";
import { TeamWorkspaceView } from "@/features/viewer/views/team-workspace-view";
import { ErrorBoundary } from "@/shared/components/error-boundary";
import { useNoTopBar } from "@/features/shell/lib/no-top-bar";
import { useFocusedColumn } from "@/features/shell/lib/use-focused-column";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { panelLayout } from "@/shared/lib/panel-behaviour";
import { boundSplitRatio } from "@/shared/stores/cli-chrome";
import { useOrgStore } from "@/shared/stores/org-store";
import { useUiStore } from "@/shared/stores/ui-store";
import {
  setPanelSize,
  usePanelFullscreen,
  usePanelMode,
  usePanelSize,
} from "@/shared/stores/panel-behaviour";
import { useViewerStore, whenTileLayoutsRestored } from "@/shared/stores/viewer-store";
import { useFileAreaExpand } from "@/shared/stores/file-area-expand";
import { FILE_AREA_DEFAULT_SPLIT, isFileAreaShown } from "@/shared/stores/file-area-state";
import { migrateNotesToTile, returnPinnedTiles } from "@/features/shell/lib/pinned-edge-store";
import { useFinderOpens } from "@/features/shell/hooks/use-finder-opens";
import { useTileAreaFileDrop } from "@/features/shell/hooks/use-tile-area-file-drop";
import { useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import {
  RIGHT_AREA,
  revealRightArea,
  setRightAreaFullscreen,
  setRightAreaOpen,
} from "@/features/shell/lib/right-area";
import { rightRange, rightShare } from "@/features/shell/lib/right-width";
import { ConsoleToggle } from "@/features/viewer/components/cli-bottom-chrome";
import { FullscreenOverlayShell } from "@/features/viewer/components/fullscreen-overlay-shell";
import { PanelRight } from "lucide-react";

import { usePanelRegistry } from "../right-pane/panel-registry";
import { selectRenderableLayout } from "../right-pane/right-pane-layout";
import { isPanelOverlayShown } from "../right-pane/panel-maximize-boundary";

import { NoTeamTabHost } from "./no-team-tab-host";
import { PanelModeMenu } from "./panel-mode-menu";
import { PinnedEdge, usePinnedEdgeShown } from "./pinned-edge";
import { RightBarColumn, RightBarOverlaySlot, useBarNavPx, useMainRowWidth } from "./right-bar";
import { TeamCrashFallback } from "./root-crash-fallback";
import { tileZonePriorityCollision } from "./tile-zone-collision";

/** Stable empty list for the `openedTeams` selector, so a nullish slice never makes a new array
 *  (a new reference every render would re-render every subscriber). */
const EMPTY_TEAMS: readonly string[] = Object.freeze<string[]>([]);

/** The workspace being dragged (for the ghost), and the team it was dragged in. */
interface ActiveDrag {
  workspaceId: string;
  teamKey: string;
}

/** The bottom slot's floor and main's above it: the slot's edge scales them down in a column too
 *  short for both, so neither is clipped. */
const SLOT_FLOOR = `var(${SLOT_FLOOR_VAR}, ${SLOT_FLOOR_PX}px)`;
const MAIN_FLOOR = `var(${MAIN_FLOOR_VAR}, ${MAIN_FLOOR_PX}px)`;

/** The right slot's drag variable: main's share of the upper row while its edge is dragged. */
const RIGHT_SPLIT_VAR = "--cs-right-split";
/** Main's share of its row with the file area while the divider between them is dragged. */
const FILE_AREA_SPLIT_VAR = "--cs-file-area-split";

/**
 * The window's main row, owned by the shell. Its left column stacks the team views (each opened
 * team keeps its nav and viewer, shown while it is the active team), the split divider, the
 * terminal section (the Agents pane and the one global CLI) and the one workspace tray; its right
 * column holds one right-pane host per team. One drag-and-drop context spans them, so a pill
 * dragged from the tray splits a tile and a tile dragged onto the tray's band reorders.
 *
 * The CLI, the tray, the divider and the terminal section always show the active team and never
 * remount on a team switch: only their content changes. Each team's right pane renders into its
 * own host, so its state and its launch context survive a switch away and back.
 *
 * Only the warm teams (the active one and the most recent others, pinned while one holds unsaved
 * edits) keep their view mounted, hidden while another team is active (RF-perf-10); the rest
 * unmount to reclaim renderer memory.
 */
/** Takes no props, so App's own re-renders (a boot gate, a team switch) never redo it. */
export const Workbench = memo(function Workbench() {
  // Debug builds only: time each team switch (store write, commit, effects, reveal) into
  // window.__csDebug.
  useEffect(() => startSwitchProfile(), []);
  const openedTeams = useViewerStore((s) => s.openedTeams ?? EMPTY_TEAMS);
  const activeOrgSlug = useOrgStore((s) => s.activeOrgSlug);
  const activeTeamName = useOrgStore((s) => s.activeTeamName);
  const activeTeamKey = useMemo(
    () => (activeOrgSlug !== null ? buildTeamKey(activeOrgSlug, activeTeamName) : null),
    [activeOrgSlug, activeTeamName],
  );
  useSwitchCommitMark(activeTeamKey);
  // SF-11: per-team error-boundary reset nonces. A team's crash fallback (Retry) bumps its nonce
  // to remount just that team's subtree; normal switches keep the boundary key stable.
  const [teamResetNonce, setTeamResetNonce] = useState<Record<string, number>>({});
  const [cliResetNonce, setCliResetNonce] = useState(0);
  const [teamRecoveryHost, setTeamRecoveryHost] = useState<HTMLDivElement | null>(null);
  // Closing a team drops its reset generation, even when nobody retries afterwards.
  useEffect(() => {
    setTeamResetNonce((m) => {
      const entries = Object.entries(m).filter(([k]) => openedTeams.includes(k));
      return entries.length === Object.keys(m).length ? m : Object.fromEntries(entries);
    });
  }, [openedTeams]);
  // A Retry also drops the nonces of teams no longer open, so the map stays bounded.
  const retryTeam = useCallback(
    (tk: string) =>
      setTeamResetNonce((m) => {
        const open = Object.fromEntries(Object.entries(m).filter(([k]) => openedTeams.includes(k)));
        return { ...open, [tk]: (m[tk] ?? 0) + 1 };
      }),
    [openedTeams],
  );

  // RF-perf-10: the render gate. A team with unsaved edits is pinned warm, since its live editor
  // buffer only exists in the mounted subtree.
  const editingDirtyPaths = useViewerStore((s) => s.editingDirtyPaths);
  const dirtyTeamKeys = useMemo(() => {
    const dirty = new Set<string>();
    for (const [tk, paths] of Object.entries(editingDirtyPaths ?? {})) {
      if ((paths?.length ?? 0) > 0) dirty.add(tk);
    }
    return dirty;
  }, [editingDirtyPaths]);
  const teamRenderSet = useTeamRenderGate({ openedTeams, dirtyTeamKeys });

  // The team-scoped empty-state ladder: no opened team, no active team, or an active team with no
  // mounted view (never a dead blank; its action opens the team).
  const { showTeamEmptyState } = resolveMainTreeSurfaces({
    openedTeamsCount: openedTeams.length,
    activeTeamName,
    activeTeamOpened: activeTeamKey !== null && openedTeams.includes(activeTeamKey),
  });
  // The team whose view (and right pane) is on screen: the active team, once it has a view.
  const shownTeam = showTeamEmptyState ? null : activeTeamKey;
  // The CLI follows the active team itself, not the shown one: it never collapses or unmounts
  // dock and tray around a view that is still being opened. Without any team there is none.
  const cliTeam = activeTeamName !== null ? activeTeamKey : null;

  // The bottom slot (`tilesBottomSlot`): there with a team unless ⌘\ hid it, sized only by its top
  // edge. The predicates below already say so; the layout reads it for the strip's row and the edge.
  const bottomSlot = useViewerStore(isBottomSlot);
  // Main's slot (`tilesMainWorkspace`, which needs the bottom slot): main is the primary area,
  // beside each team's nav, and the bottom is an area of its own.
  const mainSlot = useViewerStore(isMainSlot);
  // The primary area's tile bodies draw in the main row's body layer, which carries its id with
  // main's slot on.
  const primaryArea = useSlotAreas((s) => s.areas.find((a) => a.primary)?.id);
  // D39: the CLI's chrome is one setting for every team.
  const terminalVisible = useTerminalVisible();
  const terminalColumnShown = useViewerStore((s) => isTerminalColumnShown(s, cliTeam !== null));
  const terminalSplitShown = useViewerStore((s) => isTerminalSplitShown(s, cliTeam !== null));
  const terminalSplitRatio = useTerminalSplitRatio();
  const setTerminalSplitRatio = useViewerStore((s) => s.setTerminalSplitRatio);
  // The saved split may be the slot's, past the pane's bounds; the pane holds its own.
  const splitRatio = boundSplitRatio(terminalSplitRatio, bottomSlot);
  // Shown, the bottom slot opens over main or pushes it up, as its panel mode says; hidden, the
  // two lay out alike. Over main, it is its share of the column in pixels, never under its floor
  // and never over main's (a window shrunk after the slot grew leaves main its floor).
  const bottomMode = usePanelMode("bottom");
  const splitShare = `var(${TERM_SPLIT_VAR}, ${splitRatio})`;
  const bottomLayout = panelLayout("bottom", bottomMode, {
    share: splitShare,
    size: `min(calc(var(${SLOT_COLUMN_VAR}, 100vh) - ${MAIN_FLOOR} - 1px), max(${SLOT_FLOOR}, calc((1 - ${splitShare}) * var(${SLOT_COLUMN_VAR}, 0px))))`,
  });
  const bottomShown = bottomSlot && cliTeam !== null && terminalSplitShown;
  const bottomOver = bottomShown && bottomLayout.edgeOffset !== null;
  // Full screen needs a view to give way to: with the active team not (yet) open, the empty-state
  // ladder stays reachable beside the CLI.
  const isConsole = useViewerStore((s) => isConsoleLayout(s, shownTeam !== null));
  // With tiles on, the tile host mounts in the terminal section while it shows; while it is hidden
  // no tile host mounts, and the content area shows with no tiles over it, while the section keeps
  // its orphan reconcile. A toggle remounts the host's bodies.
  const terminalSectionShown = cliTeam !== null && (isConsole || terminalSplitShown);

  // SW-LN-B37: the first run with no saved layout settles it once, from the first team the CLI
  // shows (a team with tiles opens the pane, one without starts collapsed). A saved layout stands.
  useEffect(() => {
    if (cliTeam) useViewerStore.getState().settleInitialLayout(cliTeam);
  }, [cliTeam]);

  // F-6 AC-10: the right pane's open state and width are global.
  const rightPaneOpen = useViewerStore((s) => s.rightPaneOpen);
  const rightPaneRatio = useViewerStore((s) => s.rightPaneRatio);
  // With the tiles flag on, the pinned edge takes the right pane's place in the main window: no
  // divider, no column and no team's right pane. Neither draws until the flag is read. Under the
  // right slot ("slot") the edge is empty: no right pane and no bar.
  const edgeShown = usePinnedEdgeShown();
  const rightPaneKept = edgeShown === false;
  const rightColumnShown = shownTeam !== null && rightPaneOpen;
  const panels = usePanelRegistry((s) => s.panels);
  const rightColumnDocked = useViewerStore((s) => {
    if (!shownTeam || !s.rightPaneOpen) return false;
    const maximized = s.maximizedPanel[shownTeam];
    if (!isPanelOverlayShown(s.rightPaneLayout, panels[maximized], !!maximized)) return true;
    const layout = selectRenderableLayout(s.rightPaneLayout, (id) => panels[id] != null);
    return layout.sections.some((section) => section.group.panelIds.some((id) => id !== maximized));
  });
  // The row the right-pane divider measures and writes its drag variable on; the left column the
  // split divider measures and writes TERM_SPLIT_VAR on (the viewer and the terminal read it).
  const mainRowRef = useRef<HTMLDivElement>(null);
  const leftColumnRef = useRef<HTMLDivElement>(null);
  // The file area, beside main's slot while it holds a tab and the tiles draw: main's share of
  // their row is the divider's last drag, else half each.
  const fileAreaRowRef = useRef<HTMLDivElement>(null);
  const tilesOn = useTilesFlag();
  // With no workspace open the area fills main's row: main's slot keeps its place, hidden, and
  // a workspace opened then takes the left again.
  const noWorkspace = useViewerStore(
    (s) => cliTeam === null || (s.workspaces[cliTeam]?.length ?? 0) === 0,
  );
  // A hidden area keeps its tabs and draws nothing (but fills main with no workspace beside it).
  const fileAreaShown = useViewerStore(
    (s) => tilesOn === true && mainSlot && isFileAreaShown(s.fileArea, noWorkspace),
  );
  const fileAreaSplit = useViewerStore((s) => s.fileArea.split ?? FILE_AREA_DEFAULT_SPLIT);
  const fileAreaOnLeft = useViewerStore((s) => s.fileArea.side === "left");
  // With no team on screen, main's slot and the file area beside it hide.
  const mainHidden = cliTeam && !showTeamEmptyState ? {} : { display: "none" };
  const fileAreaExpanded = useFileAreaExpand((s) => s.expanded);
  const fileAreaFills = fileAreaShown && (noWorkspace || fileAreaExpanded);
  // Under the right slot the bar's pinned tiles come back into the tiles, once the launch's tile
  // layouts are restored and the org is known; a second org's when it is first shown.
  useEffect(() => {
    if (edgeShown !== "slot" || activeOrgSlug === null) return;
    const org = activeOrgSlug;
    void whenTileLayoutsRestored().then(() => {
      if (useOrgStore.getState().activeOrgSlug !== org) return;
      return returnPinnedTiles(org, getActiveTeamKey()).then(() =>
        migrateNotesToTile(org, getActiveTeamKey()),
      );
    });
  }, [edgeShown, activeOrgSlug]);
  // The older Notes tile follows the note it showed: at every launch, and for each org shown.
  useEffect(() => {
    if (activeOrgSlug !== null) void followOlderNotesTile(activeOrgSlug);
  }, [activeOrgSlug]);
  // With the tiles flag on, the right bar docks in the main row: the row's width decides its
  // fold, and every tile body is drawn in one layer here, so a body moving between a tile and the
  // bar keeps its parent.
  // Under the right slot there is no bar: the row is still measured, and nothing folds.
  const navPx = useBarNavPx(shownTeam, isConsole);
  useMainRowWidth(
    mainRowRef,
    edgeShown === true || edgeShown === "slot",
    navPx,
    edgeShown === true,
  );
  // Under the right slot (N1) main and right sit side by side in the upper row, and the bottom
  // spans under both. Right draws its bound workspace at its kept width (`rightPaneRatio`, the
  // edge's range: `right-width.ts`), or its empty state headed by its workspace ▾, at the same
  // width; hidden (`rightPaneOpen` off) it stays mounted and its edge is the way back.
  const rightSlot = edgeShown === "slot";
  const rightBound = useAreaState(RIGHT_AREA, cliTeam).bound !== null;
  // Right's share of the upper row, which spans the main row: `rightWidth` of the kept ratio.
  const rowPx = useRightBarDock((s) => s.mainRow);
  const rightDrawn = rightShare(rowPx, navPx, usePanelSize("right") ?? rightPaneRatio);
  // Right's column width, a share of the upper row (the left column's width): while its edge is
  // dragged, the drag's share. Opened over main, the bottom stops at its left edge, never over it.
  const rightSplit = `var(${RIGHT_SPLIT_VAR}, ${1 - rightDrawn})`;
  const rightWidth = `calc((1 - ${rightSplit}) * 100%)`;
  const bottomBesideRight = bottomOver && rightSlot && rightPaneOpen;
  // Showing its workspace, right opens over main or pushes it aside, as its panel mode says, and
  // fills the window while its full screen is on (over main and the bottom, which stay mounted).
  const rightShown = rightBound && rightPaneOpen;
  const rightFull = usePanelFullscreen("right") && rightShown;
  // Full screen, it lies in the flow as pushing does: over main, its layer would hold the overlay
  // under the bottom's.
  const rightMode = usePanelMode("right");
  const rightLayout = panelLayout("right", rightFull ? "push" : rightMode, {
    share: rightSplit,
    size: rightWidth,
  });
  // The first time the right slot is on, right shows; a hide after that stands. The
  // saved state is loaded: the app mounts the workbench only once it is.
  useEffect(() => {
    if (rightSlot) useViewerStore.getState().seedRightArea();
  }, [rightSlot]);
  const bodyLayerRef = useCallback((el: HTMLElement | null) => {
    useRightBarDock.setState({ layer: el });
  }, []);
  // Files dropped from Finder on the tiles open as tiles, wherever they live on disk.
  useTileAreaFileDrop();
  // So do files Finder opens with the app (Open With).
  useFinderOpens();
  // The one terminal section, registered so surfaces laid out against the split (the full-screen
  // inbox) find it and follow it.
  const registerSection = useCallback(
    (el: HTMLDivElement | null) => (el ? registerTerminalSection(el) : undefined),
    [],
  );

  // PT-13: restore-by-drag sensors. A short distance lets a click on a minimized pill still
  // reopen it (EW-11) while a deliberate drag starts one.
  const dragTargetRef = useRef<EventTarget | null>(null);
  const dndSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
      onActivation: ({ event }) => {
        const target = event.target;
        dragTargetRef.current =
          target instanceof Node ? (target.ownerDocument ?? document) : document;
      },
    }),
  );
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const cancelledDragRef = useRef(false);
  const endDrag = useCallback(() => {
    setActiveDrag(null);
    takeTrayReorderIntent();
  }, []);
  const handleDragStart = (event: DragStartEvent) => {
    if (event.active?.id == null || !cliTeam) return;
    cancelledDragRef.current = false;
    // SW-EW-33: unwrap the `tray:` namespace so the ghost names the bare workspace id.
    setActiveDrag({ workspaceId: unwrapDragWorkspaceId(event.active.id), teamKey: cliTeam });
  };
  const handleDragEnd = (event: DragEndEvent) => {
    const dragTeamKey = activeDrag?.teamKey ?? cliTeam;
    setActiveDrag(null);
    // A drag that outlived its team (the team changed mid-drag) drops nothing.
    if (cancelledDragRef.current || !dragTeamKey || dragTeamKey !== cliTeam) {
      takeTrayReorderIntent();
      return;
    }
    // A pill released in the tray's own band reorders the tray (and the Agents pane's cards); one
    // on a tile's edge splits or moves there, and one on a tile's center or the grid restores or
    // focuses it.
    dropWorkspace(dragTeamKey, event.active?.id, event.over?.id);
  };
  // Cancel only this pointer gesture on a team switch; a synthetic resize would notify every
  // window listener. The pointer sensor listens on the originating document, which survives
  // removal of the old team's draggable element.
  const dragTeam = activeDrag?.teamKey ?? null;
  const staleDrag = dragTeam !== null && dragTeam !== cliTeam;
  useEffect(() => {
    if (!staleDrag) return;
    cancelledDragRef.current = true;
    dragTargetRef.current?.dispatchEvent(new Event("pointercancel", { bubbles: true }));
    endDrag();
  }, [staleDrag, endDrag]);

  // With no top bar, main's strip sits at main's foot, and the file area's tabs over its column.
  const noTopBar = useNoTopBar();
  const setFileTabsCell = useUiStore((s) => s.setTopRowFileTabsSlot);
  // The column holding focus: the area's cell is marked while focus is in the area.
  const focusedColumn = useFocusedColumn();
  // Main's column, for the title bar's cells over it.
  const mainColumnRef = useReportColumn(useUiStore((s) => s.setMainColumn));
  // The file area's column, for the title bar's cell over it that holds the area's tabs.
  const fileAreaColumnRef = useReportColumn(useUiStore((s) => s.setFileAreaColumn));

  // The tray's own boundary, retried with the CLI's, so the body layer sits outside both.
  const workspaceTray = (
    <ErrorBoundary
      key={`cli-tray:${cliResetNonce}`}
      scope="global-cli-tray"
      fallback={
        <TeamCrashFallback teamKey="global-cli" onRetry={() => setCliResetNonce((n) => n + 1)} />
      }
    >
      {cliTeam && <SharedWorkspaceTray teamKey={cliTeam} />}
    </ErrorBoundary>
  );

  // The row above the bottom: the viewer region, or under the right slot main and right beside it.
  // Sized by the split while the CLI shows as a pane; hidden in full screen.
  const upperStyle: CSSProperties = isConsole
    ? { display: "none" }
    : bottomShown
      ? // Main keeps its 80px floor above the slot whatever the saved ratio; the slot grows up
        // over the rest.
        { ...bottomLayout.main, minHeight: MAIN_FLOOR }
      : { flex: cliTeam && terminalSplitShown ? `var(${TERM_SPLIT_VAR}, ${splitRatio})` : 1 };
  const fileAreaFlex = fileAreaFills
    ? "1 1 0%"
    : `calc(1 - var(${FILE_AREA_SPLIT_VAR}, ${fileAreaSplit})) 1 0%`;
  // The row main and the file area share: the area on the side it was moved to (left until then),
  // beside the divider that sizes it. The order is the visual one, which F6 follows.
  const fileAreaParts = {
    main: (
      <div
        key="main"
        ref={mainColumnRef}
        className="flex min-w-0 overflow-hidden"
        style={{
          flex: fileAreaShown ? `var(${FILE_AREA_SPLIT_VAR}, ${fileAreaSplit}) 1 0%` : "1 1 0%",
          ...mainHidden,
          ...(fileAreaFills ? { display: "none" } : {}),
        }}
      >
        <SlotFrame
          area="main"
          label="Main"
          teamKey={cliTeam}
          asSlot
          strip={workspaceTray}
          stripAtFoot={noTopBar}
        >
          <WorkspaceSlot primary teamKey={cliTeam} />
        </SlotFrame>
      </div>
    ),
    edge: fileAreaShown && !fileAreaFills && (
      <SlotEdge
        key="edge"
        containerRef={fileAreaRowRef}
        axis="horizontal"
        place="file area"
        mainRatio={fileAreaSplit}
        setMainRatio={setFileAreaSplit}
        dragVar={FILE_AREA_SPLIT_VAR}
        slotOnStart={fileAreaOnLeft}
        onReset={resetFileAreaWidth}
        data-testid="file-area-edge"
      />
    ),
    area:
      fileAreaShown &&
      (noTopBar ? (
        // With no top bar the area's column tab bar ("Open files", with its hide, expand and
        // menu) draws in a cell at the top of its own column instead of the row's.
        <div
          key="area"
          ref={fileAreaColumnRef}
          className="flex min-w-0 flex-col overflow-hidden"
          style={{ flex: fileAreaFlex }}
        >
          <div
            ref={setFileTabsCell}
            data-testid="file-area-tabs"
            data-column-focused={focusedColumn === "files" ? "" : undefined}
            className="flex h-10 min-w-0 shrink-0 items-center overflow-hidden border-b border-border"
          />
          <FileAreaRegion teamKey={cliTeam} style={{ flex: "1 1 0%", minHeight: 0 }} />
        </div>
      ) : (
        <FileAreaRegion
          key="area"
          ref={fileAreaColumnRef}
          teamKey={cliTeam}
          style={{ flex: fileAreaFlex }}
        />
      )),
  };
  const fileAreaOrder = fileAreaOnLeft
    ? (["area", "edge", "main"] as const)
    : (["main", "edge", "area"] as const);
  const viewerRegion = (
    <div
      data-testid="workbench-viewer-region"
      className={`relative flex ${mainSlot ? "flex-row" : "flex-col"} overflow-hidden min-h-0`}
      style={
        rightSlot ? { flex: "1 1 0", minWidth: 0, ...(rightShown && rightLayout.main) } : upperStyle
      }
    >
      {showTeamEmptyState && (
        <div className="flex-1 min-h-0 overflow-hidden">
          {/* SW-FU-B7: management openers land here as tabs when there is no team
                    content area; the empty state shows beneath. */}
          <NoTeamTabHost>
            <TeamWorkspaceEmptyState />
          </NoTeamTabHost>
        </div>
      )}
      <FileNavSlotHost />
      {openedTeams.map((tk) => (
        // The keyed wrapper stays for every opened team (stable reconciliation, hidden
        // while another team is active); its view renders only while the gate keeps it.
        <div
          key={tk}
          className={
            mainSlot ? "flex-none min-h-0 overflow-hidden" : "flex-1 min-h-0 overflow-hidden"
          }
          style={{
            // Settings is a tab inside the team's view, so the view stays visible for it.
            display: teamPaneVisible({
              settingsPanelOpen: false,
              isActiveTeam: activeTeamKey === tk,
            })
              ? undefined
              : "none",
          }}
        >
          {teamRenderSet.has(tk) && (
            // SF-11: a crash in one team's subtree (its portaled right pane included)
            // degrades just this team; the shell, the CLI and the other teams stay alive.
            <ErrorBoundary
              key={`team-eb:${tk}:${teamResetNonce[tk] ?? 0}`}
              scope={`team:${tk}`}
              fallback={
                <TeamCrashRecovery
                  teamKey={tk}
                  onRetry={() => retryTeam(tk)}
                  consoleMode={isConsole}
                  shown={tk === activeTeamKey}
                  host={teamRecoveryHost}
                />
              }
            >
              <TeamWorkspaceView teamKey={tk} viewer={!mainSlot} />
            </ErrorBoundary>
          )}
        </div>
      ))}
      {mainSlot && (
        // Main's slot, beside the nav and outside the team views, so a team switch never
        // remounts it. Its strip is the workspace tray; the empty-state ladder stands in
        // for it with no team on screen. The file area opens to its right, past their divider,
        // in the same row: main keeps its place in it, so opening or closing the area never
        // remounts main's slot.
        <div
          ref={fileAreaRowRef}
          data-testid="main-file-area-row"
          className="relative flex min-w-0 flex-1 overflow-hidden"
          style={mainHidden}
        >
          {/* Each child is keyed, so moving the area to the other side (or opening and closing it)
              never remounts main's slot. */}
          {fileAreaOrder.map((part) => fileAreaParts[part])}
          <FileAreaHint
            on={tilesOn === true && !fileAreaShown && !!cliTeam && !showTeamEmptyState}
            side={fileAreaOnLeft ? "left" : "right"}
            // The area's share of the row, drawn where it will open: the rest is main's.
            share={noWorkspace ? "100%" : `${(1 - fileAreaSplit) * 100}%`}
          />
        </div>
      )}
    </div>
  );

  return (
    <DndContext
      sensors={dndSensors}
      collisionDetection={tileZonePriorityCollision}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={endDrag}
    >
      <CliDragStaleContext value={staleDrag}>
        <div
          data-surface="canvas"
          ref={mainRowRef}
          data-testid="workbench"
          className="relative flex flex-1 min-h-0 overflow-hidden bg-background text-foreground"
        >
          <div ref={leftColumnRef} className="flex-1 flex flex-col overflow-hidden min-w-0">
            {/* The viewer region: the team views (nav and viewer) stacked, the active team's shown.
              Hidden in full screen, where the CLI fills the column; sized by the split while the
              CLI shows as a pane. */}
            {rightSlot ? (
              <div
                data-testid="workbench-upper-row"
                className="relative flex flex-row overflow-hidden min-h-0"
                style={upperStyle}
              >
                {viewerRegion}
                {/* Right's left edge: it resizes right while it shows, and is the way back while it
                  is hidden. With no context repo there is nothing to show and ⌘J does nothing, so
                  there is no edge. */}
                {cliTeam && (
                  <SlotEdge
                    // The left column, as wide as the upper row: its drag share reaches the
                    // bottom too, which stops at right's edge while it opens over main.
                    containerRef={leftColumnRef}
                    axis="horizontal"
                    place="right"
                    mainRatio={1 - rightDrawn}
                    setMainRatio={(r) => setPanelSize("right", Math.round((1 - r) * 10000) / 10000)}
                    dragVar={RIGHT_SPLIT_VAR}
                    collapsed={!rightPaneOpen}
                    // Only to reopen: open, right's edge only resizes (⌘J hides it).
                    onToggle={rightPaneOpen ? undefined : () => setRightAreaOpen(true)}
                    hotkeyActionId="viewer.toggle-right-pane"
                    range={(row) => rightRange(row, navPx)}
                    format={(px, row) => `${px} px, ${row > 0 ? Math.round((px / row) * 100) : 0}%`}
                    hiddenName="right area"
                    offset={(rightShown && rightLayout.edgeOffset) || undefined}
                    menu={<PanelModeMenu panel="right" />}
                    data-testid="right-slot-edge"
                  />
                )}
                <div
                  data-testid="right-slot-column"
                  className="flex min-h-0 overflow-hidden"
                  style={{
                    // Drawn at `rightWidth`; while the edge is dragged, at the drag's share.
                    ...(rightBound ? rightLayout.panel : { flex: `0 0 ${rightWidth}` }),
                    display: rightPaneOpen ? undefined : "none",
                  }}
                >
                  <SlotFrame area={RIGHT_AREA} label="Right" teamKey={cliTeam} asSlot>
                    <RightFullScreen on={rightFull}>
                      <WorkspaceSlot
                        teamKey={cliTeam}
                        shown={rightPaneOpen}
                        reveal={revealRightArea}
                      />
                    </RightFullScreen>
                  </SlotFrame>
                </div>
              </div>
            ) : (
              viewerRegion
            )}

            {/* SW-FX-8: the split divider is drawn in the pane layout whether the CLI shows or is
              collapsed, so its border stays on screen as the click-to-open target. Full screen
              has no viewer to split from. */}
            {cliTeam &&
              !isConsole &&
              (bottomSlot ? (
                // The slot's top edge resizes and collapses it, as the pane's border did. Hidden, it
                // stays as the pane's kept border, the way back: with main as the team view the
                // tray (the slot's strip) hides with it.
                <SlotEdge
                  containerRef={leftColumnRef}
                  axis="vertical"
                  place="bottom"
                  mainRatio={splitRatio}
                  setMainRatio={setTerminalSplitRatio}
                  dragVar={TERM_SPLIT_VAR}
                  collapsed={!terminalSplitShown}
                  onToggle={() => toggleTerminalWithFocus(cliTeam)}
                  hotkeyActionId="viewer.toggle-terminal"
                  offset={bottomOver ? (bottomLayout.edgeOffset ?? undefined) : undefined}
                  menu={<PanelModeMenu panel="bottom" />}
                />
              ) : (
                <TerminalSplitDivider
                  leftColumnRef={leftColumnRef}
                  viewerRatio={splitRatio}
                  collapsed={!terminalVisible}
                  onToggle={() => toggleTerminalWithFocus(cliTeam)}
                />
              ))}

            <ErrorBoundary
              key={`cli:${cliResetNonce}`}
              scope="global-cli"
              fallback={
                <TeamCrashFallback
                  teamKey="global-cli"
                  onRetry={() => setCliResetNonce((n) => n + 1)}
                />
              }
            >
              {/* The terminal section: the Agents pane on the left and the one CLI. Always mounted
              at this position; it takes the rest of the split (SF-7: the same TERM_SPLIT_VAR,
              inverted), the whole column in full screen, nothing while the CLI is collapsed. As the
              bottom slot it holds the slot (its strip, then its workspace), with the Agents list
              beside it and outside it, never under its floor; with no team, a 28px line rather
              than nothing. Opened over main, it keeps its length and draws over main's foot, its
              edge above it. */}
              <div
                ref={registerSection}
                data-testid="terminal-section"
                data-bottom-slot={bottomSlot || undefined}
                data-panel-mode={bottomShown ? bottomMode : undefined}
                className={
                  bottomOver ? "flex overflow-hidden bg-background" : "flex overflow-hidden"
                }
                style={
                  !cliTeam
                    ? { flex: bottomSlot ? `0 0 ${NO_WORKSPACE_LINE_PX}px` : "0 0 0px" }
                    : isConsole
                      ? { flex: 1 }
                      : bottomShown
                        ? {
                            ...bottomLayout.panel,
                            minHeight: SLOT_FLOOR,
                            ...(bottomBesideRight ? { width: `calc(100% - ${rightWidth})` } : {}),
                          }
                        : {
                            flex: terminalSplitShown
                              ? `calc(1 - var(${TERM_SPLIT_VAR}, ${splitRatio}))`
                              : "0 0 0px",
                            ...(bottomSlot && terminalSplitShown ? { minHeight: SLOT_FLOOR } : {}),
                          }
                }
              >
                {/* With the bottom slot on, Live agents (the nav's Agents section) is the one list of
                  live agents: the bottom holds no Agents column. */}
                {cliTeam && !bottomSlot && (
                  <DockSlotHost teamKey={cliTeam} visible={terminalColumnShown} />
                )}
                {/* With main's slot on, the tray is main's strip, and the bottom's CLI draws the
                  bottom's own area, not the foreground. */}
                <SlotFrame
                  area={BOTTOM_AREA}
                  label="Bottom"
                  teamKey={cliTeam}
                  asSlot={bottomSlot}
                  strip={mainSlot ? null : workspaceTray}
                >
                  <GlobalCli
                    teamKey={cliTeam}
                    hostTiles={terminalSectionShown}
                    primary={!mainSlot}
                  />
                </SlotFrame>
              </div>
            </ErrorBoundary>

            {edgeShown && (
              // Every tile body, drawn over the main row (this column is not positioned). A
              // labelled region read after the tile host, wherever it mounts, and before the tray.
              // Bodies take pointer input as they did inside the tile host: only a shown tile-ref
              // body, never a hidden one. Marked with the area its tiles are, so a terminal tile's
              // keys (F6 among them) are the terminal area's: main's area, or the bottom slot.
              <section
                ref={bodyLayerRef}
                aria-label="Tiles"
                data-tile-body-layer=""
                data-tile-area={mainSlot ? primaryArea : bottomSlot ? BOTTOM_AREA : undefined}
                // Holding the bottom's own bodies, it draws with the bottom over main; holding
                // main's, under it, and tells their scrollers how much of main the bottom covers.
                style={bottomOver && mainSlot ? bottomLayout.covers : undefined}
                className={`pointer-events-none absolute inset-0 ${bottomOver && !mainSlot ? "z-[1]" : "z-0"} [&_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none`}
              />
            )}

            {/* The workspace tray: one, at the bottom of the whole left column, so it never leaves
              the screen (under the CLI when it shows, under the viewer when it is collapsed). In
              full screen it portals its top part into the title bar. A direct child of this
              column: the split divider measures the column above it. As the bottom slot, it is
              the slot's top row instead. */}
            {!bottomSlot && workspaceTray}
          </div>

          <div
            ref={setTeamRecoveryHost}
            className="absolute inset-x-0 top-0 z-50 pointer-events-none"
          />

          {/* The right-pane divider: always drawn with a team on screen, open or closed, so the
            pane's left border stays as the click-to-open target. Its drag writes
            RIGHT_PANE_RATIO_VAR on this row. */}
          {rightPaneKept && shownTeam !== null && (
            <ScratchNoteWidthDivider
              containerRef={mainRowRef}
              collapsed={!rightPaneOpen}
              onToggle={() => toggleRightPaneWithFocus(shownTeam)}
            />
          )}

          {/* The right column: one host per opened team, the active team's shown. Each team view
            portals its right pane (Inbox, notes and custom panes) into its own host. */}
          {rightPaneKept && (
            <div
              data-testid="right-pane-column"
              data-surface="viewer"
              className="flex-shrink-0 overflow-hidden"
              style={{
                // Keep the fixed overlay visible while its empty docked slot takes no width.
                flex: rightColumnDocked
                  ? `0 0 calc(var(${RIGHT_PANE_RATIO_VAR}, ${rightPaneRatio}) * 100%)`
                  : "0 0 0px",
                display: rightColumnShown ? undefined : "none",
              }}
            >
              {openedTeams.map((tk) => (
                <RightPaneHost key={tk} teamKey={tk} shown={tk === activeTeamKey} />
              ))}
            </div>
          )}
          {/* The right bar, docked beside the tiles or folded over them, and its rail: main window
            only, with the tiles flag on and the right slot off. */}
          {edgeShown === true && <RightBarColumn />}
          {edgeShown === true && <RightBarOverlaySlot />}
          <PinnedEdge />
        </div>
        {/* SW-EW-17: a ghost of the dragged workspace, so edge targeting has a clear payload. */}
        <DragOverlay dropAnimation={null}>
          {activeDrag && !staleDrag ? (
            <WorkspaceDragGhost teamKey={activeDrag.teamKey} workspaceId={activeDrag.workspaceId} />
          ) : null}
        </DragOverlay>
      </CliDragStaleContext>
    </DndContext>
  );
});

/** Reports where a column lies (its left edge and width) to the title bar, which sets its cells
 *  over it, through `set`, while the returned ref's element (main's slot) is mounted. Measured again when it resizes (a nav or slot drag) and when the window does. */
function useReportColumn(
  set: (column: { left: number; width: number } | null) => void,
): (el: HTMLElement | null) => (() => void) | undefined {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const measure = () => {
        const rect = el.getBoundingClientRect();
        // Hidden, it has no column to sit over.
        set(rect.width > 0 ? { left: rect.left, width: rect.width } : null);
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      window.addEventListener("resize", measure);
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", measure);
        set(null);
      };
    },
    [set],
  );
}

/** The right area filling the window: the shared maximize overlay (`FullscreenOverlayShell`), whose
 *  bar restores it with the CLI pane's full-screen toggle, and so do ⌥⌘J and ⌘W; Esc never does.
 *  Main and the bottom stay mounted under it. */
function RightFullScreen({ on, children }: { on: boolean; children: ReactNode }) {
  const exit = useCallback(() => setRightAreaFullscreen(false), []);
  return (
    <FullscreenOverlayShell
      isFullscreen={on}
      onExit={exit}
      escExits={false}
      testId="right-slot-fullscreen"
      header={
        <div className="flex h-7 shrink-0 items-center justify-end border-b border-border px-1">
          <ConsoleToggle
            side="bottom"
            panel={{
              active: true,
              toggle: exit,
              restoreLabel: "Back to right area",
              restoreIcon: PanelRight,
            }}
          />
        </div>
      }
    >
      {children}
    </FullscreenOverlayShell>
  );
}

/** One team's right-pane host. Its element never changes for the team's lifetime, so the pane
 *  portaled into it keeps its state. */
function RightPaneHost({ teamKey, shown }: { teamKey: string; shown: boolean }) {
  const register = useCallback(
    (el: HTMLDivElement | null) => (el ? registerRightPaneHost(teamKey, el) : undefined),
    [teamKey],
  );
  useEffect(() => {
    if (shown) markSwitchRevealed();
  }, [shown]);
  return (
    <div
      ref={register}
      data-right-pane-host={teamKey}
      className="h-full"
      style={{ display: shown ? undefined : "none" }}
    />
  );
}

/** A team's portal errors still belong to that team. Console mode hides the viewer containing
 * its boundary, so recovery portals into a shell host that stays visible in either layout. */
function TeamCrashRecovery({
  teamKey,
  onRetry,
  consoleMode,
  shown,
  host,
}: {
  teamKey: string;
  onRetry: () => void;
  consoleMode: boolean;
  shown: boolean;
  host: HTMLElement | null;
}) {
  const recovery = <TeamCrashFallback teamKey={teamKey} onRetry={onRetry} />;
  if (!consoleMode) return recovery;
  return shown && host
    ? createPortal(<div className="pointer-events-auto">{recovery}</div>, host)
    : null;
}
