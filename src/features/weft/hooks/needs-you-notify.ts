// SPDX-License-Identifier: MIT
import { currentWindow } from "@/shared/lib/current-window";

import { revealSlot } from "@/features/shell/slots/reveal-slot";

/** Bring the app window forward. Window operations are best effort; none may block
 *  what the caller reveals next. */
export async function raiseWindow(): Promise<void> {
  try {
    const win = currentWindow();
    await win.unminimize().catch(() => {});
    await win.show().catch(() => {});
    await win.setFocus().catch(() => {});
  } catch {
    // No Tauri window (test / web) — the caller still reveals.
  }
}

/** Raise the app window before revealing the person's Inbox surface. */
export async function focusAndRevealBoard(): Promise<void> {
  await raiseWindow();
  revealSlot("right-pane", { surface: "inbox", intent: { focusComposer: false } });
}
