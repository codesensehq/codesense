// SPDX-License-Identifier: MIT
/** The window role flag: `main` for the main window, `satellite` for every other. The
 *  pinned edge and nav read it to draw a satellite's defaults (no pins, nav collapsed). */
import { currentWindowLabel, MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";

export type WindowRole = "main" | "satellite";

export function windowRole(): WindowRole {
  return currentWindowLabel() === MAIN_WINDOW_LABEL ? "main" : "satellite";
}
