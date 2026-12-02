// SPDX-License-Identifier: MIT
/** View → Show Main Window: the way back to a `main` hidden while a satellite is open. It runs
 *  in the focused window, a satellite included, so it never waits on the hidden `main`. */
import type { ShortcutAction } from "@/shared/lib/shortcuts/registry";
import { windowShowMain } from "@/tauri/commands";

function showMain(): void {
  void windowShowMain().catch(() => {});
}

export const SHOW_MAIN_ACTION: ShortcutAction = {
  id: "window.show-main",
  label: "Show Main Window",
  menuPath: ["View", "Show Main Window"],
  defaultKeystroke: "",
  scope: "global",
  windowScope: "focused",
  satellite: () => {
    showMain();
    return "done";
  },
  run: showMain,
};
