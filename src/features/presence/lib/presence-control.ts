// SPDX-License-Identifier: MIT
/**
 * Who may use the person's apps. An agent is **present** when the person let it use their apps
 * ("Let Atlas use my apps" on its face): only a present agent drives tiles and changes the view,
 * and presence draws it in full there (its cursor with its face, the ring, the caption). An agent
 * that is not present works through app verbs and files, and its face shows where it works. The
 * person can **hide** an agent's face; a waiting agent's ✋ badge shows whatever its setting.
 *
 * The setting is kept per role (`PresenceItem.role`), so a session that takes over the role keeps
 * it. One agent is present at a time: letting one in takes the others back. The engine owns it
 * (the gate on `tile_act` reads it there) and ends present when the agent
 * ends; this store mirrors the engine's snapshot (`presence:present-changed`), and every change
 * goes to the engine, which answers with the new snapshot.
 */
import { create } from "zustand";

import {
  presenceControlSet,
  presencePresentGet,
  presenceTakeBackAll,
  type PresentSnapshot,
} from "@/tauri/commands";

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
}

const usePresenceControls = create<PresenceControlStore>(() => ({ byRole: {} }));

/** The engine's snapshot replaces the mirror. */
export function applyPresentSnapshot(snapshot: PresentSnapshot): void {
  snapshotsApplied += 1;
  usePresenceControls.setState({ byRole: snapshot.byRole ?? {} });
}

/** How many snapshots were shown: a read that answers after a newer one keeps the newer one. */
let snapshotsApplied = 0;

/** Reads the engine's set again: after a change it refused, or on first use. */
export function refreshPresentSet(): Promise<void> {
  const seen = snapshotsApplied;
  return presencePresentGet().then(
    (snapshot) => {
      if (snapshotsApplied === seen) applyPresentSnapshot(snapshot);
    },
    () => {},
  );
}

/** Shows `patch` at once, then takes the engine's answer; a refused change reads the set again.
 *  Presence is one agent at a time, as the engine keeps it: making `role` present takes the
 *  others back here too. Settles once the engine's answer (or the set read again) is shown. */
function change(role: string, patch: Partial<PresenceControl>): Promise<void> {
  usePresenceControls.setState((s) => {
    const others = patch.present
      ? Object.fromEntries(
          Object.entries(s.byRole).map(([r, c]) => [r, r === role ? c : { ...c, present: false }]),
        )
      : s.byRole;
    return { byRole: { ...others, [role]: { ...(s.byRole[role] ?? NOT_PRESENT), ...patch } } };
  });
  return presenceControlSet(role, patch).then(applyPresentSnapshot, () => refreshPresentSet());
}

/** `item`'s setting now. */
export function presenceControlOf(item: Role): PresenceControl {
  return usePresenceControls.getState().byRole[item.role] ?? NOT_PRESENT;
}

/** `item`'s setting, re-rendering when it changes. */
export function usePresenceControl(item: Role): PresenceControl {
  return usePresenceControls((s) => s.byRole[item.role] ?? NOT_PRESENT);
}

/** "Let `<agent>` use my apps": it becomes present. Settles with the engine's answer shown, so a
 *  caller can read whether the engine took it. */
export function letUse(item: Role): Promise<void> {
  return change(item.role, { present: true });
}

/** "Take it back": it is no longer present. */
export function takeBack(item: Role): void {
  void change(item.role, { present: false });
}

/** Hides (or shows again) `item`'s face. */
export function setHidden(item: Role, hidden: boolean): void {
  void change(item.role, { hidden });
}

/** "Take back all": no agent is present. Hidden faces stay hidden. */
export function takeBackAll(): void {
  usePresenceControls.setState((s) => ({
    byRole: Object.fromEntries(
      Object.entries(s.byRole).map(([role, c]) => [role, { ...c, present: false }]),
    ),
  }));
  presenceTakeBackAll().then(applyPresentSnapshot, () => void refreshPresentSet());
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
