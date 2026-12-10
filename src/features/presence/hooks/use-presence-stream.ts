// SPDX-License-Identifier: MIT
/** Feeds agent presence from the platform action events. Rust sends them to main alone
 *  (`emit_to_owner`), so only main listens. */
import { useEffect } from "react";
import { isMainWindow } from "@/shared/lib/current-window";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { listenScoped } from "@/shared/windows/listen-scoped";
import type { ActionEvent } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";

export function usePresenceStream() {
  useEffect(() => {
    if (!isMainWindow()) return;
    const unlisten = listenScoped<ActionEvent>("app:action-event", "main-only", (event) => {
      usePresenceStore.getState().apply(event.payload);
    });
    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
}
