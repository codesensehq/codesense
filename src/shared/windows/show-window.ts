// SPDX-License-Identifier: MIT
import { windowShowSelf } from "@/tauri/commands";

/**
 * Shows this window natively, the one frontend way to: Rust marks the window shown first
 * (`window_show_self`), so a window the app had hidden counts its tiles as visible again. The
 * caller keeps its own unminimize and focus.
 */
export const showWindow = (): Promise<void> => windowShowSelf();
