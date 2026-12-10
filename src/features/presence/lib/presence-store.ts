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
