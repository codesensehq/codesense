// SPDX-License-Identifier: MIT
/**
 * The Browser tab's commands (`src-tauri/src/browser/`). The page is the browser engine's native
 * view: the tab's body tells it where to sit (`browserPlace`, once per animation frame) and the
 * address row drives it.
 */
import { invoke } from "@tauri-apps/api/core";

/** Whether a Browser tab can open in this build, and why not. */
export interface BrowserEngineStatus {
  available: boolean;
  reason: string | null;
}

/** A tab's page, as the engine reports it (`browser:state`). */
export interface BrowserState {
  key: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  /** The profile's cookies wait on macOS Keychain access: no web page loads until it's answered. */
  waitingForKeychain?: boolean;
}

/** A rect of this window's page, in CSS pixels. */
export interface PageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const BROWSER_STATE_EVENT = "browser:state";
/** A page opened a popup as a Browser tab of its own, or the popup closed itself. */
export const BROWSER_POPUP_EVENT = "browser:popup";

/** {@link BROWSER_POPUP_EVENT}'s payload: the popup's tab, the tab whose page opened it, and
 *  whether it closed itself. */
export interface BrowserPopup {
  key: string;
  opener: string;
  closed: boolean;
}

export const browserEngineStatus = () => invoke<BrowserEngineStatus>("browser_engine_status");

/** Starts the engine ahead of a first Browser tab, when Rust finds it worth it. */
export const browserPrewarm = () => invoke<void>("browser_prewarm");

/** Opens the tab's page in this window (none: a blank page under the start page). A tab that has
 *  one keeps it, and moves it here from another window. */
export const browserOpen = (key: string, url?: string) =>
  invoke<void>("browser_open", { key, url: url ?? null });

/** Puts the tab's page on `rect`, shown or hidden. */
export const browserPlace = (key: string, rect: PageRect, visible: boolean) =>
  invoke<void>("browser_place", { key, ...rect, visible });

export const browserNavigate = (key: string, url: string) =>
  invoke<void>("browser_navigate", { key, url });

export type BrowserWay = "back" | "forward" | "reload" | "stop";

export const browserGo = (key: string, way: BrowserWay) => invoke<void>("browser_go", { key, way });

/** A picture of the page (a JPEG data URL, or null when there is none), then the page hides until
 *  it is placed visible again. */
export const browserSnapshot = (key: string) => invoke<string | null>("browser_snapshot", { key });

/** The tab closed: its page goes, unless it opens again in a moment (a move to another window). */
export const browserClose = (key: string) => invoke<void>("browser_close", { key });

/** Clear browsing data (All time) in the browser engine: cookies and site data (for `origins` at
 *  once, every site at the next start) and/or cached images and files. */
export const browserClearData = (cookies: boolean, cache: boolean, origins: readonly string[]) =>
  invoke<void>("browser_clear_data", { cookies, cache, origins });
