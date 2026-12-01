// SPDX-License-Identifier: MIT
/**
 * What a tile tab says that changes on its own, by tab key: the detail an agent tab's tooltip
 * adds after its name (its model, folder and what it is doing now), and whether the tab joined
 * its bar in the background and has not been shown since. The tab's own face sets its detail as
 * it draws; a bar marks the tabs that join it behind the shown one. Each reader reads its own
 * keys only, so a change for one tab redraws only what shows that tab.
 */
import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

interface TabLive {
  detail?: string;
  arrived?: boolean;
}

const useTileTabLiveStore = create<{ byKey: Record<string, TabLive | undefined> }>(() => ({
  byKey: {},
}));

function patch(key: string, change: Partial<TabLive>): void {
  useTileTabLiveStore.setState((s) => {
    const was = s.byKey[key] ?? {};
    const next = { ...was, ...change };
    if (next.detail === was.detail && !!next.arrived === !!was.arrived) return s;
    const byKey = { ...s.byKey };
    if (next.detail === undefined && !next.arrived) delete byKey[key];
    else byKey[key] = next;
    return { byKey };
  });
}

/** Set (or, with null, clear) the detail the tab `key`'s tooltip adds after its name. */
export function setTileTabDetail(key: string, detail: string | null): void {
  patch(key, { detail: detail || undefined });
}

/** Keeps the tab `key`'s detail at `detail` while the caller is mounted. */
export function useReportTileTabDetail(key: string, detail: string | null): void {
  useLayoutEffect(() => setTileTabDetail(key, detail), [key, detail]);
  useLayoutEffect(() => () => setTileTabDetail(key, null), [key]);
}

/** Each detail of `keys`, in order (undefined where none is set). */
export function useTileTabDetails(keys: readonly string[]): (string | undefined)[] {
  return useTileTabLiveStore(useShallow((s) => keys.map((k) => s.byKey[k]?.detail)));
}

/**
 * A bar's arrivals: a tab that joins `keys` while the bar is mounted, behind the shown one, has
 * arrived until it is shown. What the bar holds when it mounts (a restored layout, another team's
 * tiles) is where it starts from, so none of it has arrived.
 */
export function useTrackTabArrivals(keys: readonly string[], shown: string): void {
  const before = useRef<readonly string[] | null>(null);
  const joined = keys.join("\n");
  useLayoutEffect(() => {
    const now = joined.split("\n");
    const was = before.current;
    if (was)
      for (const key of now) if (key !== shown && !was.includes(key)) patch(key, { arrived: true });
    patch(shown, { arrived: false });
    before.current = now;
  }, [joined, shown]);
}

/** Whether the tab `key` arrived in the background and has not been shown since. */
export function useTabArrived(key: string): boolean {
  return useTileTabLiveStore((s) => s.byKey[key]?.arrived === true);
}

export function resetTileTabLiveForTests(): void {
  useTileTabLiveStore.setState({ byKey: {} });
}
