// SPDX-License-Identifier: MIT
import { toast } from "sonner";

import { getErrorMessage, userFacingErrorMessage } from "@/shared/lib/error-message";
import { logger } from "@/shared/lib/logger";
import type { CloseResult } from "@/shared/tiling/tile-before-close";

/** Closes the person chose not to make, or that had nothing left to close: no toast. */
const SILENT = new Set(["cancelled", "notHeld", "unsavedEdits"]);

/**
 * Says when the close of tab `label` didn't happen: an error toast naming the tab, with why and
 * what would let it through, or, when the close rejected, its reason and that the tab is still open. Silent when it closed, when
 * the person declined the ask (an End or a discard of unsaved edits) and when the tab had
 * already left its tile. A shell that couldn't be ended has left the tile anyway, so its toast
 * says where it went.
 */
export function sayIfCloseFails(close: Promise<CloseResult>, label: string): void {
  const title = `Couldn’t close “${label}”`;
  close.then(
    (result) => {
      if (result.closed || SILENT.has(result.reason)) return;
      toast.error(title, {
        description:
          result.reason === "endFailed"
            ? "It’s still running in this workspace’s tray."
            : result.fix,
      });
    },
    (err: unknown) => {
      logger.warn("tiles", `closing a tile tab failed: ${getErrorMessage(err)}`);
      // The reason is a sentence before the next one: it ends with a stop.
      const why = userFacingErrorMessage(err).trimEnd();
      const stop = /[.!?…]$/.test(why) ? "" : ".";
      toast.error(title, { description: `${why}${stop} The tab is still open.` });
    },
  );
}
