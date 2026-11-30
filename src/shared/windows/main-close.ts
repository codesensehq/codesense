// SPDX-License-Identifier: MIT
/** `main`'s close handler: it flushes, then asks Rust what the close does. Only `quit` destroys
 *  the window; a hidden `main` (satellites open, or the background) and a quit that first checks
 *  the satellites for unsaved edits keep it, and so does a failed ask. */
import { flushBeforeQuit } from "@/features/dashboard/lib/quit-flush";
import { windowMainCloseAction } from "@/tauri/commands";

export async function onMainCloseRequested(
  event: { preventDefault(): void },
  destroy: () => Promise<void>,
): Promise<void> {
  event.preventDefault();
  await flushBeforeQuit();
  const action = await windowMainCloseAction().catch(() => null);
  // destroy() bypasses the event system: close() would re-emit closeRequested.
  if (action === "quit") await destroy().catch(() => {});
}
