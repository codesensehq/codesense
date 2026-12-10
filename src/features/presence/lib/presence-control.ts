// SPDX-License-Identifier: MIT
/**
 * Who may use the person's apps. An agent is **present** when the person let it use their apps
 * ("Let Atlas use my apps" on its face): only a present agent drives tiles and changes the view,
 * and presence draws it in full there (its cursor with its face, the ring, the caption). An agent
 * that is not present works through app verbs and files, and its face shows where it works. The
 * person can **hide** an agent's face; a waiting agent's ✋ badge shows whatever its setting.
 *
 * The setting is kept per role (`PresenceItem.role`), so a session that takes over the role keeps
 * it. Present ends when the agent ends (`forgetRole`); it has no expiry. Kept in memory until the
 * role's presence setting is stored.
 */
import { create } from "zustand";

import type { PresenceItem } from "./presence-item";

/** One role's presence setting. */
export interface PresenceControl {
  /** The person let it use their apps. */
  present: boolean;
  /** Its face is hidden. */
  hidden: boolean;
}

const NOT_PRESENT: PresenceControl = { present: false, hidden: false };

/** What a presence surface may draw for an agent. */
export interface PresenceDraws {
  /** Its cursor with its face, the ring and the caption, in the tile it drives. */
  overlay: boolean;
  /** Its face where it works (a tile's header, a background tab's pill), not driving. */
  face: boolean;
  /** Its ✋ badge while it waits on the person: always. */
  badge: boolean;
}

type Role = Pick<PresenceItem, "role">;

interface PresenceControlStore {
  byRole: Readonly<Record<string, PresenceControl>>;
  update: (role: string, patch: Partial<PresenceControl>) => void;
  takeBackAll: () => void;
  forget: (role: string) => void;
}

const usePresenceControls = create<PresenceControlStore>((set) => ({
  byRole: {},
  update: (role, patch) =>
    set((s) => {
      const now = s.byRole[role] ?? NOT_PRESENT;
      const next = { ...now, ...patch };
      if (next.present === now.present && next.hidden === now.hidden) return s;
      return { byRole: { ...s.byRole, [role]: next } };
    }),
  takeBackAll: () =>
    set((s) => {
      const present = Object.entries(s.byRole).filter(([, c]) => c.present);
      if (present.length === 0) return s;
      const byRole = { ...s.byRole };
      for (const [role, control] of present) byRole[role] = { ...control, present: false };
      return { byRole };
    }),
  forget: (role) =>
    set((s) => {
      if (!(role in s.byRole)) return s;
      const { [role]: _gone, ...rest } = s.byRole;
      return { byRole: rest };
    }),
}));

/** `item`'s setting now. */
export function presenceControlOf(item: Role): PresenceControl {
  return usePresenceControls.getState().byRole[item.role] ?? NOT_PRESENT;
}

/** `item`'s setting, re-rendering when it changes. */
export function usePresenceControl(item: Role): PresenceControl {
  return usePresenceControls((s) => s.byRole[item.role] ?? NOT_PRESENT);
}

/** "Let `<agent>` use my apps": it becomes present. */
export function letUse(item: Role): void {
  usePresenceControls.getState().update(item.role, { present: true });
}

/** "Take back": it is no longer present. */
export function takeBack(item: Role): void {
  usePresenceControls.getState().update(item.role, { present: false });
}

/** Hides (or shows again) `item`'s face. */
export function setHidden(item: Role, hidden: boolean): void {
  usePresenceControls.getState().update(item.role, { hidden });
}

/** "Take back all": no agent is present. Hidden faces stay hidden. */
export function takeBackAll(): void {
  usePresenceControls.getState().takeBackAll();
}

/** The agent filling `role` ended: its presence ends with it. */
export function forgetRole(role: string): void {
  usePresenceControls.getState().forget(role);
}

/** What may be drawn for an agent with `control`, `waiting` on the person or not. */
export function presenceDraws(control: PresenceControl, waiting: boolean): PresenceDraws {
  return {
    overlay: control.present && !control.hidden,
    face: !control.present && !control.hidden,
    badge: waiting,
  };
}

/** Forgets every setting (a test starts clean). */
export function resetPresenceControlsForTests(): void {
  usePresenceControls.setState({ byRole: {} });
}
