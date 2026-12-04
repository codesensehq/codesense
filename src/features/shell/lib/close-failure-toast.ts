// SPDX-License-Identifier: MIT
import { toast } from "sonner";

import { getErrorMessage } from "@/shared/lib/error-message";
import { logger } from "@/shared/lib/logger";
import type { CloseResult } from "@/shared/tiling/tile-before-close";

/** A close that rejected rather than resolving a result. */
interface CloseRejected {
  rejected: unknown;
}

/** Closes the person chose not to make, or that had nothing left to close: no toast. */
const SILENT = new Set(["cancelled", "notHeld", "unsavedEdits"]);

/**
 * Says when the close of tab `label` didn't happen: an error toast naming the tab, with why and
 * what would let it through. Silent when it closed, when the person declined the ask (an End
 * or a discard of unsaved edits) and when the tab had already left its tile. A shell that
 * couldn't be ended has left the tile anyway, so its toast says where it went.
 */
export function closeFailureToast(result: CloseResult | CloseRejected, label: string): void {
  const title = `Couldn’t close “${label}”`;
  if ("rejected" in result) {
    logger.warn("tiles", `closing a tile tab failed: ${getErrorMessage(result.rejected)}`);
    toast.error(title, { description: getErrorMessage(result.rejected) });
    return;
  }
  if (result.closed || SILENT.has(result.reason)) return;
  toast.error(title, {
    description:
      result.reason === "endFailed" ? "It’s still running in this workspace’s tray." : result.fix,
  });
}
