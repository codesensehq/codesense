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
import { createContext, useContext, type ReactNode } from "react";

import { tabsOf, type CellTabsMap } from "@/shared/tiling/tile-tabs";

import { TileTabBar, type TileTab } from "./tile-tab-bar";

export interface TileTabsView {
  /** Each cell's tabs, the same map the host is given as `cellTabs`. */
  cells: CellTabsMap;
  /** A tab's face in the bar. */
  describe(key: string): TileTab;
  onSelect(cell: string, key: string): void;
  onClose(cell: string, key: string): void;
  onReorder?(cell: string, from: number, to: number): void;
  onNewTab?(cell: string): void;
  /** The active tab's controls and identity, by its key and the cell it is in. */
  controlsOf?(key: string, cell: string): ReactNode;
  identityOf?(key: string): ReactNode;
  /** A tab's menu items, by its key: ⋯ shows the active tab's, a right-click any tab's. */
  menuOf?(key: string): ReactNode;
  /** The focused tile's cell: its frames draw the focus edge (`styles/tile-focus.css`). */
  focused?: string | null;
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

/** A tile that draws its own bar (a workspace's strip, marked `data-tile-bar`) in the frame that
 *  draws the focus edge, tint and underline while it is the focused tile. */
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

export function TileTabFrame({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  const view = useContext(TileTabsContext);
  if (!view) return <>{children}</>;
  const cell = cellOf(view.cells, tileKey);
  const tabs = tabsOf(view.cells, cell);
  const { onReorder, onNewTab } = view;
  return (
    <div
      data-tile-frame={cell}
      data-tile-focused={view.focused === cell ? "" : undefined}
      className="cs-tile-frame flex h-full w-full flex-col"
    >
      <TileTabBar
        tabs={tabs.keys.map((key) => view.describe(key))}
        activeKey={tabs.active}
        onSelect={(key) => view.onSelect(cell, key)}
        onClose={(key) => view.onClose(cell, key)}
        onReorder={onReorder && ((from, to) => onReorder(cell, from, to))}
        onNewTab={onNewTab && (() => onNewTab(cell))}
        controls={view.controlsOf?.(tabs.active, cell)}
        identity={view.identityOf?.(tabs.active)}
        menuOf={view.menuOf && ((key) => view.menuOf?.(key))}
        idsOf={(key) => ({ tab: tabIdOf(tileKey, key), panel: panelIdOf(key) })}
      />
      <div
        role="tabpanel"
        id={panelIdOf(tileKey)}
        aria-labelledby={tabIdOf(tileKey, tileKey)}
        className="relative min-h-0 flex-1"
      >
        {children}
      </div>
    </div>
  );
}
