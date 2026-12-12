// SPDX-License-Identifier: MIT
/**
 * A tile body's frame: its cell's group header and tab bar above the body (the group's three
 * chrome levels, SV-TW-331: the header names the group and holds –, expand and ×; the bar holds
 * the tabs and the selected tab's own buttons; the body is the tile's). The tile host mounts it once around
 * each body (`wrapBody`), so a tab added, closed or shown redraws the bars and never the bodies:
 * a body is the frame's `children`, the same element across those redraws.
 *
 * The window hands the tabs and their actions down through `TileTabsContext`.
 *
 * The body is its tab's panel. Each body has a frame and a bar of its own, so a tab's id names
 * the frame it is drawn in; a panel's id is its key's, since a key has one body.
 *
 * A view with a `columnBar` draws its cell's bar as a column tab bar, in a cell of the window's top
 * row over the column (`host`), instead of above each body: the shown tab's frame portals it
 * there, so it keeps this frame's context, and every tab's id is its own key's.
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useTileDragKey, useTileDropGap } from "@/features/viewer/lib/tile-drag-state";
import { tabsOf, type CellTabsMap } from "@/shared/tiling/tile-tabs";

import { clearAgentOpen } from "@/features/groups/agent-opens-store";

import { useAgentOpenTabMark } from "./agent-tab-opened";
import { useProblemTabMark } from "./agent-tab-problem";
import { useWaitingTabMark } from "./agent-tab-waiting";
import {
  groupHeaderName,
  groupRequestIdOf,
  useGroupLocked,
} from "@/features/viewer/lib/tile-group-names";
import { TileCoverChip } from "./tile-cover-chip";
import { TileLockBadge } from "./tile-lock-badge";
import { TileGroupHeader } from "./tile-group-header";
import { railNameOf, TileRailFace, TileTabBar, type TileTab } from "./tile-tab-bar";

export interface TileTabsView {
  /** Each cell's tabs, the same map the host is given as `cellTabs`. */
  cells: CellTabsMap;
  /** A tab's face in the bar. */
  describe(key: string): TileTab;
  onSelect(cell: string, key: string): void;
  onClose(cell: string, key: string): void;
  /** The box on `cell`'s header: expands its tile over the area, or restores it. Unset, no button. */
  onMaximize?(cell: string): void;
  /** Whether `cell`'s tile is the expanded one, so its box reads Restore. */
  maximizedOf?(cell: string): boolean;
  /** Whether expanding `cell` hides anything; false (it is alone), the box is disabled. */
  canMaximize?(cell: string): boolean;
  /** × on `cell`'s header: closes the whole tile, as its menu's Close tile does. Unset, the header
   *  has no ×. */
  onCloseGroup?(cell: string): void;
  /** + New tab on `cell`'s bar: asks for its menu, which opens through `onNewTabRequest`. */
  onNewTab?(cell: string): void;
  /** + New tab's menu items for `cell`; a pick calls `close`. */
  newTabMenuOf?(cell: string, close: () => void): ReactNode;
  /** Calls `open` for each request (+ New tab, ⌥⇧⌘N) for `cell`'s + New tab menu, now and until
   *  the returned unsubscribe. */
  onNewTabRequest?(cell: string, open: () => void): () => void;
  /** Before `cell`'s tabs in its bar (`TileTabBar`'s `leading`), drawn by its shown tab's frame
   *  only: an area's workspace ▾, the file area's + Workspace. */
  leadingOf?(cell: string): ReactNode;
  /** The cell whose first row starts in for the window's corner (`WindowCorner`, the nav
   *  collapsed with no top bar): main's top-left tile, under the traffic lights. */
  cornerCell?: string | null;
  /** How far that row starts in: a CSS length. */
  cornerInset?: string;
  /** A one-line bar at the top of `key`'s tab, under the tab bar and above the body's own panels
   *  (find): where else the file is open, for the file area's tabs. */
  bannerOf?(key: string): ReactNode;
  /** The active tab's controls, by its key and the cell it is in. */
  controlsOf?(key: string, cell: string): ReactNode;
  /** A tab's menu items, by its key and its cell: a right-click on any tab shows its own, and ⋯
   *  shows the active tab's unless the cell has a tile menu. */
  menuOf?(key: string, cell: string): ReactNode;
  /** A tile's ⋯ menu items, by its cell. */
  tileMenuOf?(cell: string): ReactNode;
  /** Renames a tab's label in place (a shell's or an agent's, as `canRename` says). */
  onRename?(cell: string, key: string, name: string): void;
  canRename?(key: string): boolean;
  /** A double-click on the pill of a tab that doesn't rename: reveals its file in the nav. */
  onRevealTab?(key: string): void;
  /** `cell`'s group name now, read when its edit opens. */
  groupNameOf?(cell: string): string | null;
  /** The scope whose tree the cells are, for what a group's spans cover. Unset, no cover chip. */
  scopeId?: string;
  /** Renames `cell`'s group (an empty name puts the default back); why it can't, else null. */
  onRenameGroup?(cell: string, name: string): string | null;
  /** The focused tile's cell: its frames draw the focus edge (`styles/tile-focus.css`). */
  focused?: string | null;
  /** The tiles' drag, pressed on a tab of `cell` (its key) or on its bar's empty part (null). */
  onDragPress?(cell: string, key: string | null, e: PointerEvent<HTMLElement>): void;
  /** The cells' bar draws as a column tab bar in `host`, a cell of the window's top row over
   *  their column, labelled `label`, and not above their bodies. */
  columnBar?: {
    host: HTMLElement;
    label: string;
    /** The bar's hide button, as `TileTabBar`'s `column.hide`. */
    hide?: { label: string; keys: string; onHide: () => void; side?: "left" | "right" };
    /** The bar's expand button, as `TileTabBar`'s `column.expand`. */
    expand?: { label: string; keys: string; expanded: boolean; onToggle: () => void };
    /** The column's own rows at the end of its ⋯, as `TileTabBar`'s `column.menu`. */
    menu?: ReactNode;
  };
}

export const TileTabsContext = createContext<TileTabsView | null>(null);

/** A folded cell's rail: its front tab, and how many tabs it holds. */
function railOfCell(view: TileTabsView, cell: string) {
  const { keys, active } = tabsOf(view.cells, cell);
  return { tab: view.describe(active), count: keys.length };
}

/** A folded cell's rail face, read from the window's tabs, so it follows them while folded. */
export function CellRailFace({ cell }: { cell: string }) {
  const view = useContext(TileTabsContext);
  return view ? <TileRailFace {...railOfCell(view, cell)} /> : null;
}

/** A folded cell's name, from the same tabs: its rail's tooltip and accessible name. */
export function CellRailName({ cell }: { cell: string }) {
  const view = useContext(TileTabsContext);
  return view ? <>{railNameOf(railOfCell(view, cell).tab)}</> : null;
}

/** The cell whose tabs hold `key`: the cell listing it, else the key's own one-tab cell. */
export function cellOf(cells: CellTabsMap, key: string): string {
  for (const [cell, tabs] of cells) if (tabs.keys.includes(key)) return cell;
  return key;
}

/** What starts the row of the frame drawing `frameKey`: its cell's leading, drawn only in the
 *  frame of the cell's shown tab, so it mounts once. */
export function useTileLeading(frameKey: string): ReactNode {
  const view = useContext(TileTabsContext);
  if (!view?.leadingOf) return undefined;
  const cell = cellOf(view.cells, frameKey);
  return tabsOf(view.cells, cell).active === frameKey ? view.leadingOf(cell) : undefined;
}

const panelIdOf = (key: string) => `tile-panel:${encodeURIComponent(key)}`;
const tabIdOf = (frame: string, key: string) =>
  `tile-tab:${encodeURIComponent(frame)}:${encodeURIComponent(key)}`;

/** A tile frame. Under the window's corner its first row, the group's header, starts past it. */
const FRAME =
  "cs-tile-frame flex h-full w-full flex-col data-[window-corner]:[&>:first-child]:pl-[var(--window-corner-w)]";

/** The frame attributes that put `cell`'s first row past the window's corner, when it is the
 *  corner's cell. */
function cornerOf(view: TileTabsView, cell: string) {
  if (!view.cornerCell || view.cornerCell !== cell) return {};
  return {
    "data-window-corner": "",
    style: { "--window-corner-w": view.cornerInset } as CSSProperties,
  };
}

/** A workspace tile in the frame that draws its focus edge while it is the focused tile, with
 *  its own tab bar (`bar`, its terminals' tabs) above the body. */
export function TileFocusFrame({
  tileKey,
  bar,
  children,
}: {
  tileKey: string;
  bar?: ReactNode;
  children: ReactNode;
}) {
  const view = useContext(TileTabsContext);
  if (!view) return <>{children}</>;
  const cell = cellOf(view.cells, tileKey);
  return (
    <div
      data-tile-frame={cell}
      data-tile-focused={view.focused === cell ? "" : undefined}
      {...cornerOf(view, cell)}
      className={FRAME}
    >
      {bar}
      {/* The body keeps its place whether or not the bar draws, so it never remounts. */}
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}

export function TileTabFrame({
  tileKey,
  overlay = false,
  bar,
  children,
}: {
  tileKey: string;
  /** Shown as a pin's overlay: no tab bar, whose close, drag and menu act on the tree. */
  overlay?: boolean;
  /** The bar drawn instead of the cell's own: a workspace tile's, for a tab joined to it. */
  bar?: ReactNode;
  children: ReactNode;
}) {
  const view = useContext(TileTabsContext);
  if (!view) return <>{children}</>;
  return (
    <CellFrame view={view} tileKey={tileKey} overlay={overlay} bar={bar}>
      {children}
    </CellFrame>
  );
}

function CellFrame({
  view,
  tileKey,
  overlay,
  bar,
  children,
}: {
  view: TileTabsView;
  tileKey: string;
  overlay: boolean;
  bar?: ReactNode;
  children: ReactNode;
}) {
  const cell = cellOf(view.cells, tileKey);
  const tabs = tabsOf(view.cells, cell);
  const dropGap = useTileDropGap(cell);
  const dragKey = useTileDragKey(cell);
  const { onNewTab, onDragPress, onRename, onNewTabRequest } = view;
  const shownAs = overlay ? view.describe(tileKey) : null;
  const { columnBar } = view;
  // A waiting agent's tab carries its mark, as does a crashed or offline one's, read for this
  // bar's tabs alone.
  const waitingMark = useWaitingTabMark(tabs.keys);
  const problemMark = useProblemTabMark(tabs.keys);
  // A tab an agent just added says so until the person touches it.
  const openedMark = useAgentOpenTabMark(tabs.keys);
  // Each tab's body has a frame of its own; only the shown one's bar edits a name or opens + New
  // tab, so a rename or + New tab request opens once. A pin's overlay draws no bar.
  const shown = !overlay && tabs.active === tileKey;
  const [newTabOpen, setNewTabOpen] = useState(false);
  const leading = useTileLeading(tileKey);
  useEffect(
    () => (shown && onNewTabRequest ? onNewTabRequest(cell, () => setNewTabOpen(true)) : undefined),
    [shown, cell, onNewTabRequest],
  );
  const frameRef = useRef<HTMLDivElement>(null);
  // The group's name edits in its header, opened from the bar's ⋯ Rename group… once that menu
  // has closed.
  const [groupEditing, setGroupEditing] = useState(false);
  // A locked group keeps its name and has no ×, until the person unlocks it from ⋯.
  const locked = useGroupLocked(view.scopeId, cell);
  const renamesGroup = shown && !!view.onRenameGroup && !locked;
  // The group's header: its readable name (never its shown tab's), –, the one expand and
  // ×. A bar of the frame's own (a workspace leaf's) draws its own; a column bar has none.
  const header =
    shown && !bar && !columnBar ? (
      <TileGroupHeader
        name={groupHeaderName(cell, view.groupNameOf?.(cell))}
        onRename={renamesGroup ? (name) => view.onRenameGroup?.(cell, name) ?? null : undefined}
        editing={groupEditing}
        onEditingChange={setGroupEditing}
        onMaximize={view.onMaximize && (() => view.onMaximize?.(cell))}
        maximized={view.maximizedOf?.(cell)}
        canMaximize={view.canMaximize?.(cell)}
        onClose={!locked && view.onCloseGroup ? () => view.onCloseGroup?.(cell) : undefined}
        // The header drags the whole group, as the bar's empty part does: the same zones.
        onDragPress={onDragPress && ((e) => onDragPress(cell, null, e))}
      >
        {locked && <TileLockBadge />}
        {view.scopeId && <TileCoverChip scopeId={view.scopeId} cell={cell} />}
      </TileGroupHeader>
    ) : null;
  const tabBar = (
    <TileTabBar
      tabs={tabs.keys.map((key) => openedMark(waitingMark(problemMark(view.describe(key)))))}
      activeKey={tabs.active}
      onSelect={(key) => {
        clearAgentOpen(key);
        view.onSelect(cell, key);
      }}
      onClose={(key) => view.onClose(cell, key)}
      // A locked group's header has no ×, so its one tab keeps its own: a tab always closes.
      groupCloses={!!header && !!view.onCloseGroup && !locked}
      onNewTab={onNewTab && (() => onNewTab(cell))}
      newTabMenu={view.newTabMenuOf?.(cell, () => setNewTabOpen(false))}
      newTabOpen={newTabOpen}
      onNewTabOpenChange={setNewTabOpen}
      leading={leading}
      controls={view.controlsOf?.(tabs.active, cell)}
      menuOf={view.menuOf && ((key) => view.menuOf?.(key, cell))}
      tileMenu={view.tileMenuOf?.(cell)}
      // A column bar is the cell's one bar: each tab's id is its own key's, as its panel names.
      idsOf={(key) => ({ tab: tabIdOf(columnBar ? key : tileKey, key), panel: panelIdOf(key) })}
      onDragPress={onDragPress && ((e, key) => onDragPress(cell, key, e))}
      dropGap={dropGap}
      dragKey={dragKey}
      onRename={shown && onRename ? (key, name) => onRename(cell, key, name) : undefined}
      canRename={view.canRename}
      onRevealTab={view.onRevealTab}
      {...(renamesGroup
        ? {
            groupRequestId: groupRequestIdOf(cell),
            onRenameGroupRequest: () => setGroupEditing(true),
          }
        : {})}
      column={
        columnBar && {
          label: columnBar.label,
          onTabOut: () => focusFirstStop(frameRef.current),
          hide: columnBar.hide,
          expand: columnBar.expand,
          menu: columnBar.menu,
        }
      }
    />
  );
  return (
    <div
      ref={frameRef}
      data-tile-frame={cell}
      data-tile-focused={view.focused === cell ? "" : undefined}
      {...cornerOf(view, cell)}
      className={FRAME}
      onFocusCapture={() => clearAgentOpen(tileKey)}
      onPointerDownCapture={() => clearAgentOpen(tileKey)}
    >
      {/* The panel keeps its place whether or not the bar draws, so the body never remounts. */}
      {header}
      {shownAs
        ? null
        : bar
          ? bar
          : columnBar
            ? // One column bar for the cell: its shown tab's frame draws it, in the top row's
              // cell. A body kept past its tab's close is in no cell, and draws none.
              view.cells.get(cell)?.active === tileKey && createPortal(tabBar, columnBar.host)
            : tabBar}
      {shownAs ? null : view.bannerOf?.(tileKey)}
      <div
        {...(shownAs
          ? { role: "region", "aria-label": shownAs.fullName ?? shownAs.name }
          : {
              role: "tabpanel",
              id: panelIdOf(tileKey),
              "aria-labelledby": tabIdOf(tileKey, tileKey),
            })}
        className="relative min-h-0 flex-1"
      >
        {children}
      </div>
    </div>
  );
}

/** What Tab would reach first in `el`. */
const TAB_STOPS =
  "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]";

/** Focuses the first control Tab reaches in `el` that shows, and says whether there was one. */
function focusFirstStop(el: HTMLElement | null): boolean {
  const stop = [...(el?.querySelectorAll<HTMLElement>(TAB_STOPS) ?? [])].find(
    (c) => c.tabIndex >= 0 && c.getClientRects().length > 0,
  );
  stop?.focus();
  return !!stop;
}
