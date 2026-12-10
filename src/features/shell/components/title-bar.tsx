// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

import { CliBottomChrome } from "@/features/viewer/components/cli-bottom-chrome";
import { ViewerTabs } from "@/features/viewer/components/viewer-tabs";
import { startDragging } from "@/shared/lib/titlebar";
import { isMac } from "@/shared/lib/shortcuts/keystroke";
import { NO_TEAM_SENTINEL, useActiveTeamKey } from "@/shared/lib/team-key";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useActiveWorkspaceContext } from "@/shared/hooks/use-active-workspace-context";
import { useIsConsole } from "@/shared/hooks/use-is-console";
import { useTeamPipelineRepoPath } from "@/shared/hooks/use-team-pipeline-repo-path";
import { FileAreaShowButton } from "@/features/shell/file-area/file-area-show-button";
import { useFocusedColumn } from "@/features/shell/lib/use-focused-column";
import { useLandmark } from "@/shared/tiling/landmarks";
import { IdentityMenu } from "@/features/shell/components/identity-menu";
import { TerminalServersTitleBarNotice } from "@/features/machines/components/terminal-servers-notice";
import { StatusLine } from "@/features/shell/components/status-line";
import { TopRowColumnCell } from "@/features/shell/components/top-row-column-cell";
import { InboxTitleCount } from "@/features/shell/components/pinned-edge";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useNoTopBar } from "@/features/shell/lib/no-top-bar";
import { TRAFFIC_LIGHT_WIDTH } from "@/features/shell/components/window-bar";

export { TRAFFIC_LIGHT_WIDTH };

/**
 * App-wide title bar. Single 40px chrome row for the whole app.
 *
 * Layout (left → right):
 *   - On macOS, a 78px drag-only spacer reserved for the Overlay traffic lights; elsewhere the
 *     window keeps its native title bar, so the row starts at a 12px gutter (`pl-3`) that
 *     mirrors the right one.
 *
 *     Guard: on Windows and Linux the OS draws the title bar and its minimise, maximise and close
 *     controls, and this row sits below it. Don't draw window controls here. Custom controls
 *     come only with `decorations: false` for those platforms and a design for them, together.
 *   - SW-OC-28: the identity menu (`context repo ▾`, the repo's name alone) — the one place to
 *     switch context repo and to reach Private, agent
 *     definitions, routines, Machines and Settings (agent accounts have no menu row yet,
 *     SV-ENG-78).
 *   - Middle (flex-1): the viewer's doc tabs (`<ViewerTabs />`) in
 *     viewer/shared modes; in console (full-screen CLI) mode it instead
 *     hosts the **workspace switcher** — the single `WorkspaceTray` is
 *     portaled into a slot here (SW-EW-34 v2), so full CLI reads as a
 *     terminal app: no markdown-viewer/doc tabs, the workspace chips up top.
 *   - Right: in console, the CLI controls (`<CliBottomChrome />`:
 *     layout preset · full-screen EXIT · epic-repos) ride here behind a divider
 *     so the EXIT toggle is always visible top-right.
 *
 * With main a slot (tiles on, `tilesMainWorkspace`) the row is the window's top row, in cells over
 * the columns below: the nav cell (traffic lights and the repo) spans the nav's column, so the
 * repo truncates only with it, and the next cell spans main's column and holds main's workspace
 * controls (`WorkspaceBarChrome`, portaled in from main's slot; the left nav lists the
 * workspaces). There is no separate strip row. What the
 * cells leave of the row stays title bar, room for a later cell.
 *
 * Drag region: the outer container is `titlebar-drag` + `startDragging`;
 * interactive children are auto-excluded from drag via the
 * `-webkit-app-region: no-drag` CSS rule on `.titlebar-drag button`.
 *
 * With main a slot and the nav drawn there is no row at all (`useNoTopBar`): the traffic lights,
 * the identity menu and the Inbox are the nav's window bar (`WindowBar`), the status line and the
 * terminal-servers notice its foot, main's strip sits at main's foot, the file area's tabs its own
 * bar, and main starts at the window's top edge.
 */
export function TitleBar() {
  return useNoTopBar() ? null : <TopBarRow />;
}

function TopBarRow() {
  // T.6: gate the `ViewerTabs` strip on "any workspace focused in the active
  // team's bar" instead of the retired `selectedRepoPath` + `viewMode` compound.
  const teamKey = useActiveTeamKey();
  // SLW-FX-11: also read the workspace-derived synthetic `repoPath`
  // (`contextRepoPath`) from the SAME call — it's viewer-state-only and
  // hydrated before the window shows, so it's a valid pre-discovery fallback
  // for the `ViewerTabs` prop (see the tab gate below).
  const { workspace, repoPath: contextRepoPath } = useActiveWorkspaceContext();
  // SW-EW-24 / SW-FX-37: tabs are team-keyed. Resolve the team-stable
  // pipeline repoPath (the team's first source repo's synthetic, regardless
  // of which workspace is focused) for the gate + the action-caller prop.
  // Identity `repoPath` ("" for a slug-less workspace) would let an epic
  // integration workspace's team-keyed tabs vanish — `tabRepoPath` resolves
  // independently of `sourceRepoSlug` so they stay mounted.
  const tabRepoPath = useTeamPipelineRepoPath(workspace, teamKey);
  // SLW-FX-11 (bug 2): the cold-open render-gate signal. `tabRepoPath` is
  // org-store-derived and stays "" until `useOrgDiscovery` finishes its async
  // disk crawl (well after the window paints), so gating the strip on it hid
  // the doc tabs on first paint despite the tab DATA being viewer-store-only
  // and already hydrated. `hasTabs` reads the EXACT slice `ViewerTabs` renders
  // (`openTabs[teamKey]`) — workspace-kind-agnostic (covers epic workspaces,
  // which carry no `sourceRepoSlug`) and available before `show()`. It is the
  // truest "is there anything to show" signal, and it doubly serves SW-EW-24
  // AC-6: a genuinely repo-less team with no open tabs still renders nothing.
  const hasTabs = useViewerStore((s) => (s.openTabs?.[teamKey]?.length ?? 0) > 0);
  // With main's slot on there is no viewer to show the tabs in: files open as tiles in main.
  const mainSlot = useViewerStore(isMainSlot);
  // SLW-FX-11: the `ViewerTabs` PROP (not the mount trigger) — org-store
  // `tabRepoPath` when discovery has landed, else the workspace-derived
  // synthetic fallback (`contextRepoPath`, action-readiness during the
  // pre-discovery window), else "" (epic / no slug yet). `contextRepoPath` is
  // deliberately PROP-ONLY, never a mount condition: the mount rides
  // `tabRepoPath || hasTabs` (below), so a slug-bearing workspace with zero
  // open tabs can't mount an empty strip pre-discovery — keeping SW-EW-24 AC-6
  // byte-for-byte.
  const effectiveTabRepoPath = tabRepoPath || contextRepoPath || "";

  // SW-EW-34 v2: console (full-screen CLI) is its own immersive terminal mode —
  // hide ALL markdown-viewer chrome (doc tabs) and host the workspace switcher
  // here instead (the single WorkspaceTray, portaled into the slot below by the
  // terminal view). Doc tabs render only in viewer/shared modes.
  const isConsole = useIsConsole();
  // Callback-ref into ui-store so the terminal view can portal the tray here.
  const setConsoleSwitcherSlot = useUiStore((s) => s.setConsoleSwitcherSlot);
  // The traffic lights overlay the row only on macOS.
  const trafficLights = isMac();
  // With main a slot, main's workspace pills sit in this row, in a cell over main's column, and
  // the nav cell (window controls and repo) spans the nav's column.
  const topRow = mainSlot && !isConsole;
  const setTopRowWorkspaceSlot = useUiStore((s) => s.setTopRowWorkspaceSlot);
  const mainColumn = useUiStore((s) => (topRow ? s.mainColumn : null));
  // With the file area open, its tabs sit in a cell over its column, after main's.
  const setTopRowFileTabsSlot = useUiStore((s) => s.setTopRowFileTabsSlot);
  const fileAreaColumn = useUiStore((s) => (topRow ? s.fileAreaColumn : null));
  // The side the area is on: its cell leads the row's cells on the left, and follows main's on the
  // right.
  const areaOnLeft = useViewerStore((s) => s.fileArea.side === "left");
  // A hidden area keeps its tabs behind a button at the end of main's cell (with a workspace
  // open: with none the area fills main and has no hiding).
  const fileAreaHidden = useViewerStore(
    (s) =>
      topRow &&
      s.fileArea.hidden &&
      s.fileArea.tabs.length > 0 &&
      (s.workspaces[teamKey]?.length ?? 0) > 0,
  );
  // The column holding focus, which the top row marks under its cell.
  const focusedColumn = useFocusedColumn();
  // The nav cell ends where the first column after the nav begins: the file area's when it is on
  // the left, else main's, else (no workspace open) the file area's, which then fills main.
  const firstColumn =
    areaOnLeft && fileAreaColumn && mainColumn ? fileAreaColumn : (mainColumn ?? fileAreaColumn);
  // Under the area on the left, main's cell starts past the divider between them.
  const mainGap =
    areaOnLeft && fileAreaColumn && mainColumn
      ? Math.max(0, mainColumn.left - (fileAreaColumn.left + fileAreaColumn.width))
      : 0;
  const fileTabsCell = topRow && fileAreaColumn && (
    // The file area's tabs (its column tab bar, portaled in from the area) over its column.
    <TopRowColumnCell
      ref={setTopRowFileTabsSlot}
      column={fileAreaColumn}
      after={areaOnLeft ? null : mainColumn}
      fixed={areaOnLeft && !!mainColumn}
      testId="title-bar-file-tabs"
      focused={focusedColumn === "files"}
    />
  );
  // The window's first F6 stop.
  const landmarkRef = useLandmark("title-bar");
  // With the tiles flag on, the Inbox's count is here while the Inbox is neither placed nor pinned.
  const [tiles, setTiles] = useState(false);
  useEffect(() => {
    let live = true;
    void tilesEnabled().then((on) => live && setTiles(on));
    return () => {
      live = false;
    };
  }, []);

  // The window controls' clearance and the identity menu, in the nav cell or at the row's start.
  const navParts = (
    <>
      {/* macOS traffic-light clearance. */}
      {trafficLights && (
        <div
          data-testid="title-bar-traffic-lights"
          style={{ width: TRAFFIC_LIGHT_WIDTH }}
          className="flex-shrink-0 h-10"
          aria-hidden="true"
        />
      )}

      {/* SW-OC-28: whose space you're in, anchored where macOS users look for it;
          tabs or pills flow from it to the right. Capped so a long name can't
          starve the lane — it truncates instead. Pinned to row 1. */}
      <div
        className={`flex min-w-0 max-w-64 ${topRow ? "flex-shrink" : "flex-shrink-0"} h-10 items-center self-start`}
      >
        <IdentityMenu />
      </div>
    </>
  );

  return (
    <div
      ref={landmarkRef}
      role="banner"
      data-testid="title-bar"
      className="titlebar-drag flex-shrink-0 flex flex-col border-b border-border bg-background"
    >
      {/* Traffic lights, identity, the single-row switcher/doc tabs and controls.
          The row grows with content while native controls keep their clearance. */}
      <div
        onMouseDown={(e) => {
          // Skip the macOS traffic-light zone (close/minimize/zoom) so
          // startDragging doesn't steal the mousedown from native controls.
          if (trafficLights && e.clientX < TRAFFIC_LIGHT_WIDTH) return;
          startDragging(e);
        }}
        className={`@container/titlebar min-h-10 flex items-start${trafficLights || topRow ? "" : " pl-3"}`}
      >
        {topRow ? (
          // The nav cell: over the nav's column, so the repo's name truncates only with the nav.
          <div
            data-testid="title-bar-nav-cell"
            data-column-focused={focusedColumn === "nav" ? "" : undefined}
            className={`flex h-10 min-w-0 flex-shrink-0 items-center self-start overflow-hidden border-r border-border pr-1.5${trafficLights ? "" : " pl-3"}`}
            style={
              firstColumn
                ? { width: Math.max(firstColumn.left, trafficLights ? TRAFFIC_LIGHT_WIDTH : 0) }
                : undefined
            }
          >
            {navParts}
          </div>
        ) : (
          <>
            {navParts}
            <div
              className="mx-1.5 flex-shrink-0 h-10 self-start flex items-center"
              aria-hidden="true"
            >
              <div className="h-4 w-px bg-border/70" />
            </div>
          </>
        )}

        {/* Middle region — doc tabs (viewer/shared) OR, in console, the slot the
            single WorkspaceTray is portaled into (the workspace switcher). The
            identity menu sits before it; everything else rare lives in that
            menu, so the lane gets the rest of the row. */}
        <div
          data-testid="title-bar-middle"
          className={`flex-1 min-w-0 min-h-10 flex ${isConsole || topRow ? "items-start" : "items-end"}`}
        >
          {/* SLW-FX-11 (bug 2): the `ViewerTabs` strip mounts when there's
              something to show — a resolved repo (`tabRepoPath`) OR persisted open
              tabs (`hasTabs`, viewer-state-only, hydrated before `show()`, covers
              epic workspaces and a repo-less team whose `workspace` is null). The
              prop still feeds the best-available key (`effectiveTabRepoPath`), so
              `tabRepoPath` wins once orgs load. No tabs and no repo → no empty strip
              (SW-EW-24 AC-6). */}
          {!isConsole && !mainSlot && (hasTabs || (workspace !== null && tabRepoPath)) && (
            <ViewerTabs repoPath={effectiveTabRepoPath} />
          )}
          {areaOnLeft && fileTabsCell}
          {topRow && (
            // Main's cell: its workspace pills, portaled in from main's slot, and the hidden file
            // area's button. What the cell leaves of the row (and its own empty space) is title
            // bar: it drags the window.
            <div
              data-testid="title-bar-main-cell"
              data-column-focused={focusedColumn === "main" ? "" : undefined}
              className={`flex h-10 min-w-0 items-center ${areaOnLeft && fileAreaColumn ? "border-l border-border" : ""}`}
              // With the file area's cell after it, it keeps main's width exactly, so that cell
              // starts over the area; with no workspace open the area fills main, and main's
              // cell has no column to sit over.
              style={
                mainColumn
                  ? {
                      flex: `0 ${fileAreaColumn && !areaOnLeft ? 0 : 1} ${mainColumn.width}px`,
                      marginLeft: mainGap,
                    }
                  : fileAreaColumn
                    ? { display: "none" }
                    : { flex: "1 1 0px" }
              }
            >
              <div
                ref={setTopRowWorkspaceSlot}
                data-testid="title-bar-workspaces"
                className="flex h-10 min-w-0 flex-1 items-center"
              />
              {fileAreaHidden && <FileAreaShowButton teamKey={teamKey} />}
            </div>
          )}
          {!areaOnLeft && fileTabsCell}
          {isConsole && (
            <div
              ref={setConsoleSwitcherSlot}
              data-testid="console-switcher-slot"
              // Align the shared single-row strip with identity and controls.
              className="flex-1 min-w-0 flex items-start"
            />
          )}
        </div>

        {/* CLI controls and Inbox keep their native top position. */}
        {/* Right gutter (`pr-3`) gives the last control the same breathing room the
            traffic lights get on the left, instead of hugging the window edge. */}
        <div className="flex flex-shrink-0 h-10 items-center self-start gap-1.5 pl-1.5 pr-3">
          <StatusLine />
          {tiles && <InboxTitleCount />}
          {/* SW-EW-34 v2: in console the CLI controls (layout · EXIT ·
              epic-repos) ride the right cluster behind a divider, so the
              full-screen EXIT toggle is always visible top-right. The divider rides
              with the chrome (`leadingDivider`) so it can't strand alone when the
              chrome self-gates to null. */}
          {isConsole && <CliBottomChrome placement="titlebar" leadingDivider trailingDivider />}
          {/* SW-AGR-19: terminal servers older than this app — only while some
              are and the user has not dismissed that set. */}
          {teamKey !== NO_TEAM_SENTINEL && <TerminalServersTitleBarNotice teamKey={teamKey} />}
        </div>
      </div>
    </div>
  );
}
