// SPDX-License-Identifier: MIT
/**
 * Keeps main's mirror of the engine's present set: a first read, then every snapshot the
 * engine sends (`presence:present-changed`), so the agent list, the overlay and the face menu
 * all read the set the `tile_act` gate enforces.
 */
import { useEffect } from "react";

import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { listenScoped } from "@/shared/windows/listen-scoped";
import type { PresentSnapshot } from "@/tauri/commands";

import { applyPresentSnapshot, refreshPresentSet } from "../lib/presence-control";

export function usePresentSetMirror() {
  useEffect(() => {
    void refreshPresentSet();
    const unlisten = listenScoped<PresentSnapshot>(
      "presence:present-changed",
      "main-only",
      (event) => applyPresentSnapshot(event.payload),
    );
    return () => void unlisten.then(safeUnlisten).catch(() => {});
  }, []);
}
