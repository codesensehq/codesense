// SPDX-License-Identifier: MIT
/**
 * The Browser tabs' pages, by tile key, as the engine reports them (`browser:state`): the tab's
 * name and spinner, and the address row, read them. One listener per window, started by the first
 * Browser tab it shows.
 */
import { create } from "zustand";

import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { listenScoped } from "@/shared/windows/listen-scoped";

import { BROWSER_STATE_EVENT, type BrowserState } from "./browser-commands";

interface BrowserPagesState {
  pages: Readonly<Record<string, BrowserState>>;
  apply(state: BrowserState): void;
  forget(key: string): void;
}

export const useBrowserPages = create<BrowserPagesState>((set) => ({
  pages: {},
  apply: (state) => set((s) => ({ pages: { ...s.pages, [state.key]: state } })),
  forget: (key) =>
    set((s) => {
      if (!(key in s.pages)) return s;
      const { [key]: _gone, ...pages } = s.pages;
      return { pages };
    }),
}));

let listening: Promise<() => void> | null = null;

/** Starts this window's one listener for page changes; later calls do nothing. */
export function listenToBrowserPages(): void {
  if (listening) return;
  listening = listenScoped<BrowserState>(BROWSER_STATE_EVENT, "every-window", (event) =>
    useBrowserPages.getState().apply(event.payload),
  );
  listening.catch(() => {
    listening = null;
  });
}

/** Stops the listener (tests). */
export function stopListeningToBrowserPages(): void {
  void listening?.then(safeUnlisten).catch(() => {});
  listening = null;
}
