// SPDX-License-Identifier: MIT
/**
 * The file area's region, beside main's workspace (on its left until moved): one tile of the
 * existing file viewer (`FileTilePanels`, through the tile host's bodies) whose tabs are the
 * window's `fileArea`. Its
 * tab bar (`TileTabBar`) is a column tab bar, "Open files", in the cell over the area
 * (`topRowFileTabsSlot`): the title bar's, or with no top bar (`useNoTopBar`) the one the workbench
 * draws at the top of the area's column. Until that cell is drawn, the bar sits above the file as
 * in any tile. The workbench draws the area while it holds a tab,
 * beside main's slot and its divider (`workbench.tsx`).
 *
 * Its tabs' faces, controls and menus are the ones every tile's bar shows (`useCellTabs`); a
 * select, a close, and the focus edge are the area's own (`file-area.ts`). It has no + New tab
 * and no Move to ▸: those act on a workspace's tree, which never holds the area. Its menus end
 * with Send to workspace ▸ (`file-area-send-menu.tsx`), and a tab drags out to a workspace's
 * tiles as every tab drags, or along the strip to reorder (`tile-drop-handler.ts`).
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type Ref } from "react";

import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { controlsOfTab, menuOfTab } from "@/features/shell/components/cell-tab-parts";
import { FileAreaHost } from "@/features/shell/components/tile-host-mount";
import { startTileDrag } from "@/features/shell/components/tile-drop-handler";
import { useCellTabs } from "@/features/shell/components/use-cell-tabs";
import { sayIfCloseFails } from "@/features/shell/lib/close-failure-toast";
import { NewWorkspaceButton } from "@/features/viewer/components/new-workspace-button";
import type { TileTabsView } from "@/features/viewer/components/tile-tab-frame";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useFileAreaExpand } from "@/shared/stores/file-area-expand";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { registerLandmarkPart, useLandmark } from "@/shared/tiling/landmarks";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

import { AlsoOpenBar } from "./also-open-bar";
import {
  activateFileAreaTab,
  closeFileAreaTab,
  FILE_AREA_ATTR,
  FILE_AREA_CELL,
  FILE_TABS_LABEL,
  isFocusInFileArea,
  setFileAreaHidden,
  toggleFileAreaExpanded,
} from "./file-area";
import { FileAreaMenuItems } from "./file-area-menu";
import { SendListMenu, SendToWorkspaceItem } from "./file-area-send-menu";

const NO_REPLACE = () => {};

/** The area's shown tab, in its bar wherever that draws: F6 enters the area on it. */
const SHOWN_TAB = '[data-tile-bar] [role="tab"][aria-selected="true"]';

/** Whether keyboard focus is inside the area, followed as it moves. */
function useFocusInFileArea(): boolean {
  const [inside, setInside] = useState(isFocusInFileArea);
  useEffect(() => {
    const follow = () => setInside(isFocusInFileArea());
    document.addEventListener("focusin", follow);
    document.addEventListener("focusout", follow);
    return () => {
      document.removeEventListener("focusin", follow);
      document.removeEventListener("focusout", follow);
    };
  }, []);
  return inside;
}

export function FileAreaRegion({
  ref,
  teamKey,
  style,
}: {
  ref?: Ref<HTMLDivElement>;
  /** The team on screen: tab faces name another team's file by its team. */
  teamKey: string | null;
  style?: CSSProperties;
}) {
  const tabs = useViewerStore((s) => s.fileArea.tabs);
  const side = useViewerStore((s) => s.fileArea.side);
  const active = useViewerStore((s) => s.fileArea.active);
  const [bodyLayer, setBodyLayer] = useState<HTMLElement | null>(null);
  const focused = useFocusInFileArea();
  // With no workspace open the area fills main, and its bar leads with + Workspace: the place a
  // workspace will take, left of the area.
  const noWorkspace = useViewerStore((s) => !teamKey || (s.workspaces[teamKey]?.length ?? 0) === 0);
  const columnCell = useUiStore((s) => s.topRowFileTabsSlot);
  const hideKeys = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-file-area"));
  const expandKeys = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-terminal-zoom"));
  const expanded = useFileAreaExpand((s) => s.expanded);
  // An area that stops drawing (hidden, closed) comes back at its width.
  useEffect(() => () => useFileAreaExpand.getState().set(false), []);
  // An F6 stop, with the area's shown tab as its entry, and its tabs in the top row part of it.
  const landmarkRef = useLandmark("file-area", true, SHOWN_TAB);
  const setRegion = useCallback(
    (el: HTMLDivElement | null) => {
      landmarkRef(el);
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [landmarkRef, ref],
  );
  useEffect(
    () => (columnCell ? registerLandmarkPart("file-area", columnCell) : undefined),
    [columnCell],
  );
  const { view: base } = useCellTabs(teamKey, FILE_AREA_CELL, "area");
  const view = useMemo<TileTabsView>(() => {
    const cells: CellTabsMap = new Map([
      [FILE_AREA_CELL, { keys: [...tabs], active: active ?? tabs[0] ?? FILE_AREA_CELL }],
    ]);
    return {
      cells,
      describe: base.describe,
      onRevealTab: base.onRevealTab,
      canRename: base.canRename,
      onRename: base.onRename,
      onSelect: (_cell, key) => activateFileAreaTab(key),
      onClose: (_cell, key) => sayIfCloseFails(closeFileAreaTab(key), base.describe(key).name),
      controlsOf: (key) => controlsOfTab(key, NO_REPLACE),
      menuOf: (key) => {
        const own = menuOfTab(key, teamKey ?? "", "area");
        if (!teamKey) return own;
        return (
          <>
            {own}
            {own && <DropdownMenuSeparator />}
            <SendToWorkspaceItem teamKey={teamKey} tabKey={key} />
          </>
        );
      },
      // A pill, by its key: out to a workspace's tiles, or along the strip to reorder.
      onDragPress: (cell, key, e) => {
        if (!teamKey || key === null) return;
        void startTileDrag({
          teamKey,
          source: { kind: "outside", cell, key },
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          bar: e.currentTarget.closest<HTMLElement>("[data-testid='tile-tab-bar']"),
        });
      },
      focused: focused ? FILE_AREA_CELL : null,
      leadingOf: () =>
        noWorkspace && teamKey ? <NewWorkspaceButton teamKey={teamKey} /> : undefined,
      bannerOf: (key) => <AlsoOpenBar teamKey={teamKey} tileKey={key} />,
      columnBar: columnCell
        ? {
            host: columnCell,
            label: FILE_TABS_LABEL,
            menu: <FileAreaMenuItems />,
            // With no workspace open the area fills main: nothing to hide it for, or to expand.
            expand: noWorkspace
              ? undefined
              : {
                  label: "Expand file area",
                  keys: expandKeys,
                  expanded,
                  onToggle: () => void toggleFileAreaExpanded(),
                },
            hide: noWorkspace
              ? undefined
              : {
                  label: "Hide file area",
                  keys: hideKeys,
                  onHide: () => setFileAreaHidden(true),
                  side,
                },
          }
        : undefined,
    };
  }, [
    tabs,
    active,
    base,
    teamKey,
    focused,
    noWorkspace,
    columnCell,
    hideKeys,
    expandKeys,
    expanded,
    side,
  ]);
  return (
    <div
      ref={setRegion}
      {...{ [FILE_AREA_ATTR]: "" }}
      role="region"
      aria-label="File area"
      data-testid="file-area"
      className="relative min-w-0 overflow-hidden"
      style={style}
    >
      <FileAreaHost cell={FILE_AREA_CELL} teamKey={teamKey} view={view} bodyLayer={bodyLayer} />
      {teamKey && <SendListMenu teamKey={teamKey} tabKey={active} />}
      <div
        ref={setBodyLayer}
        data-file-area-layer=""
        className="pointer-events-none absolute inset-0 z-0"
      />
    </div>
  );
}
