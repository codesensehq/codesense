// SPDX-License-Identifier: MIT
/** Feeds agent presence from the platform action events. Rust sends them to main alone
 *  (`emit_to_owner`), so only main listens. An agent's presence ends with its session: once the
 *  roster shows it ended, it is forgotten, so an ended agent is no longer at work anywhere. */
import { useEffect } from "react";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { isMainWindow } from "@/shared/lib/current-window";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { listenScoped } from "@/shared/windows/listen-scoped";
import type { ActionEvent } from "../lib/presence-model";
import { endedSessions, usePresenceStore } from "../lib/presence-store";

export function usePresenceStream() {
  useEffect(() => {
    if (!isMainWindow()) return;
    const unlisten = listenScoped<ActionEvent>("app:action-event", "main-only", (event) => {
      usePresenceStore.getState().apply(event.payload);
    });
    const stopForgetting = useAgentListProjectionStore.subscribe((now, before) => {
      if (now.sessions === before.sessions) return;
      const { forget } = usePresenceStore.getState();
      for (const session of endedSessions(before.sessions, now.sessions)) forget(session);
    });
    return () => {
      stopForgetting();
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
}
