// SPDX-License-Identifier: MIT
/**
 * A tile body's size class. The host mounts `TileSizeProvider` in each body's wrapper
 * (`wrapBody`); it reads the host's rect for its tile and sets state only when the class
 * changes, so a drag inside one class renders nothing below it. It has no observer of its own:
 * the host's rects are the one measurement. A folded rect keeps the class it had. A body outside
 * a host (the flag-off overlay, the satellite window) reads `full`.
 *
 * Beside the class it hands the tile's tab bar its own fit (`useTabBarFit`), so the bar redraws
 * when what it has room for changes and a body never does.
 */
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";

import {
  FULL_BAR,
  FULL_SIZE,
  tabBarFit,
  tileSizeClass,
  type TabBarFit,
  type TileSizeClass,
} from "./size-class";
import { useTileHost, type TileRect } from "./tile-host";

export const TileSizeClassContext = createContext<TileSizeClass>(FULL_SIZE);

/** This body's size class; `full` outside a tile. */
export function useTileSizeClass(): TileSizeClass {
  return useContext(TileSizeClassContext);
}

export const TabBarFitContext = createContext<TabBarFit>(FULL_BAR);

/** What this tile's tab bar has room for; everything outside a tile. */
export function useTabBarFit(): TabBarFit {
  return useContext(TabBarFitContext);
}

export function TileSizeProvider({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  const host = useTileHost();
  const [size, setSize] = useState<TileSizeClass>(() => classOf(host.getTileRect(tileKey)));
  const [fit, setFit] = useState<TabBarFit>(() => fitOf(host.getTileRect(tileKey)));
  useLayoutEffect(() => {
    const changed = (rect: TileRect) => {
      if (rect.folded) return;
      setSize(tileSizeClass(rect));
      const next = tabBarFit(rect.width);
      setFit((prev) => (sameFit(prev, next) ? prev : next));
    };
    const rect = host.getTileRect(tileKey);
    if (rect) changed(rect);
    return host.subscribeTileRect(tileKey, changed);
  }, [host, tileKey]);
  return (
    <TileSizeClassContext.Provider value={size}>
      <TabBarFitContext.Provider value={fit}>{children}</TabBarFitContext.Provider>
    </TileSizeClassContext.Provider>
  );
}

const classOf = (rect: TileRect | null) => (rect ? tileSizeClass(rect) : FULL_SIZE);
const fitOf = (rect: TileRect | null) => (rect ? tabBarFit(rect.width) : FULL_BAR);
const sameFit = (a: TabBarFit, b: TabBarFit) =>
  a.folders === b.folders && a.agentNames === b.agentNames && a.fits === b.fits;
