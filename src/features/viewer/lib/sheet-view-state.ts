// SPDX-License-Identifier: MIT
/**
 * What an Excel tile shows of itself to the strips around its grid: the sheets and which is
 * open, the selected cell with its formula, and a note when an agent's open asked for something
 * the file doesn't have. The app bar and the status line are separate components given only the
 * tile's key, so the grid publishes here by that key and they read it. Window-local state.
 */
import { useSyncExternalStore } from "react";

export interface SheetTab {
  name: string;
  rows: number;
  cols: number;
  shownRows: number;
  shownCols: number;
}

export interface SheetSelection {
  address: string;
  /** The formula's source (no "="), shown as text, never evaluated. */
  formula: string | null;
  /** What the cell shows. */
  text: string;
}

export interface SheetView {
  sheets: readonly SheetTab[];
  active: number;
  selection: SheetSelection | null;
  note: string | null;
}

const views = new Map<string, SheetView>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Sets a tile's view, replacing the one before. */
export function publishSheetView(key: string, view: SheetView): void {
  views.set(key, view);
  notify();
}

/** Changes part of a tile's view; does nothing for a tile that has none. */
export function patchSheetView(key: string, patch: Partial<SheetView>): void {
  const view = views.get(key);
  if (!view) return;
  const next = { ...view, ...patch };
  if ((Object.keys(patch) as (keyof SheetView)[]).every((k) => Object.is(view[k], next[k]))) return;
  views.set(key, next);
  notify();
}

export function clearSheetView(key: string): void {
  if (views.delete(key)) notify();
}

export const sheetViewOf = (key: string): SheetView | null => views.get(key) ?? null;

export const useSheetView = (key: string): SheetView | null =>
  useSyncExternalStore(subscribe, () => views.get(key) ?? null);

export function resetSheetViewsForTests(): void {
  views.clear();
  notify();
}
