// SPDX-License-Identifier: MIT
/**
 * `main`'s boot hand-back. Once `main` has applied its saved state, it tells the registry
 * (`window_main_state_applied`, in `src-tauri/src/windows/persist.rs`). The registry re-sends
 * the saved items still returning from `windows.json` as `window:items-returned`, which
 * `items-returned.ts` opens, and answers with the recovery notices, shown here once. `App`
 * calls it once `loadPersistedState` settles, which it does even when the load fails, so a
 * failed load still leaves `main` able to take the items back.
 */
import { toast } from "sonner";

import { logger } from "@/shared/lib/logger";
import { windowMainStateApplied } from "@/tauri/commands";

/** Reports `main`'s saved state applied and shows the notices the registry answers with. */
export async function reportMainStateApplied(): Promise<void> {
  try {
    const { notices } = await windowMainStateApplied();
    for (const notice of notices) toast.info(notice);
  } catch (e) {
    logger.warn("windows", `main state applied was not reported: ${String(e)}`);
  }
}
