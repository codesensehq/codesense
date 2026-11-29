// SPDX-License-Identifier: MIT
/**
 * A tile body's size class. The host mounts `TileSizeProvider` in each body's wrapper
 * (`wrapBody`); it reads the host's rect for its tile and sets state only when the class
 * changes, so a drag inside one class renders nothing below it. It has no observer of its own:
 * the host's rects are the one measurement. A folded rect keeps the class it had. A body outside
 * a host (the flag-off overlay, the satellite window) reads `full`.
 */
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";

import { FULL_SIZE, tileSizeClass, type TileSizeClass } from "./size-class";
import { useTileHost, type TileRect } from "./tile-host";

export const TileSizeClassContext = createContext<TileSizeClass>(FULL_SIZE);

/** This body's size class; `full` outside a tile. */
export function useTileSizeClass(): TileSizeClass {
  return useContext(TileSizeClassContext);
}

export function TileSizeProvider({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  const host = useTileHost();
  const [size, setSize] = useState<TileSizeClass>(() => classOf(host.getTileRect(tileKey)));
  useLayoutEffect(() => {
    const changed = (rect: TileRect) => {
      if (!rect.folded) setSize(tileSizeClass(rect));
    };
    const rect = host.getTileRect(tileKey);
    if (rect) changed(rect);
    return host.subscribeTileRect(tileKey, changed);
  }, [host, tileKey]);
  return <TileSizeClassContext.Provider value={size}>{children}</TileSizeClassContext.Provider>;
}

const classOf = (rect: TileRect | null) => (rect ? tileSizeClass(rect) : FULL_SIZE);
