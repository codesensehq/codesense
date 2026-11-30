// SPDX-License-Identifier: MIT
/** Next Window: focuses the window after the calling one in `window_list` order (`main`, then
 *  satellites by window number), wrapping through `main`. It runs in the focused window, so a
 *  satellite's runner moves on from that satellite. It has no default chord: macOS cycles with
 *  ⌘`, which no binding may take. */
import type { ShortcutAction } from "@/shared/lib/shortcuts/registry";
import { currentWindowLabel } from "@/shared/lib/current-window";
import { windowFocus, windowList, type WindowRow } from "@/tauri/commands";

/** The label after `current` in `rows`, wrapping; the first row when `current` isn't listed;
 *  null when there's no other window. */
export function nextWindowLabel(rows: readonly WindowRow[], current: string): string | null {
  if (rows.length < 2) return null;
  const at = rows.findIndex((r) => r.label === current);
  return rows[(at + 1) % rows.length]?.label ?? null;
}

async function focusNextWindow(current: string): Promise<void> {
  const next = nextWindowLabel(await windowList(), current);
  if (next !== null) await windowFocus(next);
}

export const NEXT_WINDOW_ACTION: ShortcutAction = {
  id: "window.next",
  label: "Next Window",
  // Its Settings category; the native menu builds no item for it (macOS has ⌘` and the Window
  // menu).
  menuPath: ["Go", "Next Window"],
  defaultKeystroke: "",
  scope: "global",
  windowScope: "focused",
  satellite: ({ label }) => {
    void focusNextWindow(label).catch(() => {});
    return "done";
  },
  run: () => {
    void focusNextWindow(currentWindowLabel()).catch(() => {});
  },
};
