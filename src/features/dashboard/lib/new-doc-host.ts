// SPDX-License-Identifier: MIT
/**
 * What the New menus that live outside the file tree (the Context header's +, a tile's + New tab
 * menu) reach the tree's creating through. The tree's owner registers one host per team: it names
 * the folder a New lands in by default and creates in it. A menu with no host (no tree on screen
 * for its team) has nothing to create into.
 */
import { create } from "zustand";
import { useSyncExternalStore } from "react";

import { oneShotRequest } from "@/features/viewer/lib/one-shot-request";

import type { NewPick } from "./new-doc-types";

export interface NewDocTarget {
  dir: string;
  /** The folder's name for "New in ‹folder›". */
  label: string;
  /** Why nothing can be created there, or null. */
  readOnly: string | null;
}

export interface NewDocHost {
  /** Where a New lands when no folder is named. */
  target(): NewDocTarget;
  /** Creates `pick` in `dir` (the default target's when omitted); Only me per `onlyMe`. */
  create(pick: NewPick, opts?: { dir?: string; onlyMe?: boolean }): void;
  /** Only me is on until the menu says otherwise: the tree shows a Private source. */
  onlyMeDefault: boolean;
  /** The team whose private items are off, so an Only me file won't apply there. */
  onlyMeOffFor: string | null;
}

const hosts = create<{ byTeam: Record<string, NewDocHost> }>(() => ({ byTeam: {} }));

/** Registers `host` as `teamKey`'s; the returned function removes it (when still the one). */
export function registerNewDocHost(teamKey: string, host: NewDocHost): () => void {
  hosts.setState((s) => ({ byTeam: { ...s.byTeam, [teamKey]: host } }));
  return () =>
    hosts.setState((s) => {
      if (s.byTeam[teamKey] !== host) return s;
      const { [teamKey]: _gone, ...rest } = s.byTeam;
      return { byTeam: rest };
    });
}

/** `teamKey`'s host now, or undefined. */
export function getNewDocHost(teamKey: string): NewDocHost | undefined {
  return hosts.getState().byTeam[teamKey];
}

/** `teamKey`'s host; a render reading it redraws when it is registered or replaced. */
export function useNewDocHost(teamKey: string): NewDocHost | undefined {
  return useSyncExternalStore(hosts.subscribe, () => hosts.getState().byTeam[teamKey]);
}

/** The folder row each team last clicked, and the file that was open then: the selection holds
 *  only while that file stays the open one, since a click on a file selects the file instead. */
const selection = create<{ byTeam: Record<string, { dir: string; openFile: string | null }> }>(
  () => ({ byTeam: {} }),
);

export function selectNewDocFolder(teamKey: string, dir: string, openFile: string | null): void {
  selection.setState((s) => ({ byTeam: { ...s.byTeam, [teamKey]: { dir, openFile } } }));
}

/** The selected tree folder of `teamKey`, or null when another file was opened since. */
export function selectedNewDocFolder(teamKey: string, openFile: string | null): string | null {
  const sel = selection.getState().byTeam[teamKey];
  return sel && sel.openFile === openFile ? sel.dir : null;
}

/** A request for the Context header's + menu of `teamKey` (⌥⌘N): the header takes it once. */
const menuRequests = oneShotRequest<{ teamKey: string }>();

export const useNewMenuRequest = menuRequests.store;

/** Asks `teamKey`'s header to open its + menu. Dropped when no header takes it by the next task. */
export function requestNewMenu(teamKey: string): void {
  menuRequests.ask({ teamKey });
}

/** Takes the pending request when it is for `teamKey`, clearing it; true then. */
export function takeNewMenuRequest(teamKey: string): boolean {
  return menuRequests.take((r) => r.teamKey === teamKey) !== null;
}
