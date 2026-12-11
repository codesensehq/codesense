// SPDX-License-Identifier: MIT
import { isMainWindow } from "@/shared/lib/current-window";
import { windowShowSelf } from "@/tauri/commands";

/**
 * Shows this window natively, the one frontend way to: Rust marks the window shown first
 * (`window_show_self`), so a window the app had hidden counts its tiles as visible again. The
 * caller keeps its own unminimize and focus.
 */
export const showWindow = (): Promise<void> => windowShowSelf();

/** How long the main window may stay hidden at launch before it is shown anyway: after the boot
 *  gates' own watchdog (12 s), so the normal path always shows it first. */
export const MAIN_SHOW_FALLBACK_MS = 15_000;

/**
 * The main window is created hidden and shown once its state is applied (`App`). If launch never
 * gets there (the app's code fails to load, or a boot step hangs), it is shown anyway after
 * {@link MAIN_SHOW_FALLBACK_MS}, so CodeSense is never running with no window to see what went
 * wrong in; showing a shown window does nothing. Call once, first thing at launch. Returns the
 * cancel.
 */
export function showMainWindowEventually(after = MAIN_SHOW_FALLBACK_MS): () => void {
  if (!isMainWindow()) return () => {};
  const timer = setTimeout(() => void showWindow().catch(() => {}), after);
  return () => clearTimeout(timer);
}
