// SPDX-License-Identifier: MIT
/** Agent presence for this window, fed by `usePresenceStream`. In memory only. */
import { create } from "zustand";
import { applyActionEvent, type ActionEvent, type PresenceBySession } from "./presence-model";

interface PresenceStore {
  bySession: PresenceBySession;
  apply: (event: ActionEvent) => void;
  /** Forgets a session, when it ends. */
  forget: (session: string) => void;
}

/** The sessions that ended between two reads of the roster: listed alive before, and now gone or
 *  exited (an exited session's row reads `alive: false`). A session the roster never listed alive
 *  is not among them: its first step may come before its row. */
export function endedSessions(
  before: readonly { sessionId?: string | null; alive?: boolean }[] | null,
  after: readonly { sessionId?: string | null; alive?: boolean }[] | null,
): string[] {
  const liveNow = new Set(
    (after ?? []).filter((r) => r.alive !== false && r.sessionId).map((r) => r.sessionId!),
  );
  const ended = new Set<string>();
  for (const r of before ?? []) {
    if (r.sessionId && r.alive !== false && !liveNow.has(r.sessionId)) ended.add(r.sessionId);
  }
  for (const r of after ?? []) if (r.sessionId && r.alive === false) ended.add(r.sessionId);
  return [...ended];
}

export const usePresenceStore = create<PresenceStore>((set) => ({
  bySession: {},
  apply: (event) =>
    set((s) => {
      const bySession = applyActionEvent(s.bySession, event);
      return bySession === s.bySession ? s : { bySession };
    }),
  forget: (session) =>
    set((s) => {
      if (!(session in s.bySession)) return s;
      const { [session]: _gone, ...rest } = s.bySession;
      return { bySession: rest };
    }),
}));
