// SPDX-License-Identifier: MIT
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { liveHub } from "@/features/dashboard/lib/live-hub";
import { useEqualSelector } from "@/shared/hooks/use-equal-selector";
import { structurallyEqual } from "@/shared/lib/structural-equal";
import {
  useInboxProjection,
  useInboxProjectionStore,
  useWatchInboxProjection,
} from "./use-inbox-projection";
import { inboxCountsRowFor, joinInboxSessions } from "../projection";
import { loadInboxSessions } from "../api";
import { logger } from "@/shared/lib/logger";
import type { SessionListRow } from "@/tauri/commands";

export type { SessionListRow } from "@/tauri/commands";

interface SessionsState {
  sessions: SessionListRow[] | null;
  load: () => Promise<void>;
}
export const useInboxSessionsStore = create<SessionsState>((set) => ({
  sessions: null,
  load: async () => {
    try {
      set({ sessions: await loadInboxSessions() });
    } catch (error) {
      logger.info("inbox", `Session projection read failed: ${String(error)}`);
    }
  },
}));
let watchers = 0;
let stop: (() => void) | null = null;
function watch() {
  if (++watchers === 1) {
    void useInboxSessionsStore.getState().load();
    stop = liveHub.watch("sessions", "all", (snapshot) => {
      useInboxSessionsStore.setState({
        sessions: snapshot.snapshot as unknown as SessionListRow[],
      });
    });
  }
  return () => {
    if (--watchers === 0) {
      stop?.();
      stop = null;
    }
  };
}
/** Keep the shared session list read while the caller is mounted, without subscribing to it. */
export function useWatchInboxSessions(): void {
  useEffect(watch, []);
}
export function useInboxSessions(): SessionListRow[] | null {
  useWatchInboxSessions();
  const sessions = useInboxSessionsStore((s) => s.sessions);
  const counts = useInboxProjection();
  return useMemo(() => (sessions ? joinInboxSessions(sessions, counts) : null), [sessions, counts]);
}
/** The session list alone, with no inbox counts: who is there, not what they have unread. */
export function useInboxSessionList(): SessionListRow[] | null {
  useWatchInboxSessions();
  return useInboxSessionsStore((s) => s.sessions);
}
/**
 * One handle's row of {@link useInboxSessions}, its inbox counts joined: another session's
 * change, in the list or its counts, redraws no caller.
 */
export function useInboxSessionOf(handle: string | null | undefined): SessionListRow | null {
  useWatchInboxSessions();
  useWatchInboxProjection();
  const session = useInboxSessionsStore(
    useEqualSelector(
      (s) => (handle ? (s.sessions?.find((r) => r.handle === handle) ?? null) : null),
      structurallyEqual,
    ),
  );
  const counts = useInboxProjectionStore(
    useEqualSelector(
      (s) => (session ? inboxCountsRowFor(s.counts, session.team, session.handle) : undefined),
      structurallyEqual,
    ),
  );
  return useMemo(
    () => (session && counts ? { ...session, ...counts } : session),
    [session, counts],
  );
}
