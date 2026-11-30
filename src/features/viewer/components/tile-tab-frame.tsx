// SPDX-License-Identifier: MIT
/**
 * A tile body's frame: its cell's tab bar above the body. The tile host mounts it once around
 * each body (`wrapBody`), so a tab added, closed or shown redraws the bars and never the bodies:
 * a body is the frame's `children`, the same element across those redraws.
 *
 * The window hands the tabs and their actions down through `TileTabsContext`.
 *
 * The body is its tab's panel. Each body has a frame and a bar of its own, so a tab's id names
 * the frame it is drawn in; a panel's id is its key's, since a key has one body.
 */
import { createContext, useContext, type PointerEvent, type ReactNode } from "react";

import { useTileDragKey, useTileDropGap } from "@/features/viewer/lib/tile-drag-state";
import { tabsOf, type CellTabsMap } from "@/shared/tiling/tile-tabs";

import { TileTabBar, type TileTab } from "./tile-tab-bar";

export interface TileTabsView {
  /** Each cell's tabs, the same map the host is given as `cellTabs`. */
  cells: CellTabsMap;
  /** A tab's face in the bar. */
  describe(key: string): TileTab;
  onSelect(cell: string, key: string): void;
  onClose(cell: string, key: string): void;
  onNewTab?(cell: string): void;
  /** The active tab's controls and identity, by its key and the cell it is in. */
  controlsOf?(key: string, cell: string): ReactNode;
  identityOf?(key: string): ReactNode;
  /** A tab's menu items, by its key: ⋯ shows the active tab's, a right-click any tab's. */
  menuOf?(key: string): ReactNode;
  /** The focused tile's cell: its frames draw the focus edge (`styles/tile-focus.css`). */
  focused?: string | null;
  /** The tiles' drag, pressed on a tab of `cell` (its key) or on its bar's empty part (null). */
  onDragPress?(cell: string, key: string | null, e: PointerEvent<HTMLElement>): void;
}

export const TileTabsContext = createContext<TileTabsView | null>(null);

/** The cell whose tabs hold `key`: the cell listing it, else the key's own one-tab cell. */
function cellOf(cells: CellTabsMap, key: string): string {
  for (const [cell, tabs] of cells) if (tabs.keys.includes(key)) return cell;
  return key;
}

const panelIdOf = (key: string) => `tile-panel:${encodeURIComponent(key)}`;
const tabIdOf = (frame: string, key: string) =>
  `tile-tab:${encodeURIComponent(frame)}:${encodeURIComponent(key)}`;

/** A workspace tile in the frame that draws its focus edge while it is the focused tile: the
 *  edge only (a workspace tile has no tab bar). */
export function TileFocusFrame({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  const view = useContext(TileTabsContext);
  if (!view) return <>{children}</>;
  const cell = cellOf(view.cells, tileKey);
  return (
    <div
      data-tile-frame={cell}
      data-tile-focused={view.focused === cell ? "" : undefined}
      className="cs-tile-frame h-full w-full"
    >
      {children}
    </div>
  );
}

export function TileTabFrame({
  tileKey,
  overlay = false,
  children,
}: {
  tileKey: string;
  /** Shown as a pin's overlay: no tab bar, whose close, drag and menu act on the tree. */
  overlay?: boolean;
  children: ReactNode;
}) {
  const view = useContext(TileTabsContext);
  if (!view) return <>{children}</>;
  return (
    <CellFrame view={view} tileKey={tileKey} overlay={overlay}>
      {children}
    </CellFrame>
  );
}

function CellFrame({
  view,
  tileKey,
  overlay,
  children,
}: {
  view: TileTabsView;
  tileKey: string;
  overlay: boolean;
  children: ReactNode;
}) {
  const cell = cellOf(view.cells, tileKey);
  const tabs = tabsOf(view.cells, cell);
  const dropGap = useTileDropGap(cell);
  const dragKey = useTileDragKey(cell);
  const { onNewTab, onDragPress } = view;
  const shownAs = overlay ? view.describe(tileKey) : null;
  return (
    <div
      data-tile-frame={cell}
      data-tile-focused={view.focused === cell ? "" : undefined}
      className="cs-tile-frame flex h-full w-full flex-col"
    >
      {/* The panel keeps its place whether or not the bar draws, so the body never remounts. */}
      {shownAs ? null : (
        <TileTabBar
          tabs={tabs.keys.map((key) => view.describe(key))}
          activeKey={tabs.active}
          onSelect={(key) => view.onSelect(cell, key)}
          onClose={(key) => view.onClose(cell, key)}
          onNewTab={onNewTab && (() => onNewTab(cell))}
          controls={view.controlsOf?.(tabs.active, cell)}
          identity={view.identityOf?.(tabs.active)}
          menuOf={view.menuOf && ((key) => view.menuOf?.(key))}
          idsOf={(key) => ({ tab: tabIdOf(tileKey, key), panel: panelIdOf(key) })}
          onDragPress={onDragPress && ((e, key) => onDragPress(cell, key, e))}
          dropGap={dropGap}
          dragKey={dragKey}
        />
      )}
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
