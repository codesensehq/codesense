// SPDX-License-Identifier: MIT
import { create } from "zustand";

import { buildTeamKey, getActiveTeamKey, parseTeamKey } from "@/shared/lib/team-key";

import { openTargetInTiles } from "./open-target-in-tiles";
import { fileTileKeyOf, liveCopyOf } from "./tile-key-actions";

/** A file a click resolved: its team and absolute path, with the anchor it was asked at. */
export interface QuickViewFile {
  kind: "file";
  org: string;
  team: string;
  path: string;
  hash?: string;
}

/** What the quick view can show. One shell for every kind, so a file and an agent feel the
 *  same: header, Open, Esc, ↵, and a second click on the same thing closes it. */
export type QuickViewTarget = QuickViewFile;

/** A click that peeks carries this, so the click outside that would close the view lets the
 *  peek decide (a second click on the same thing closes it, another replaces it). */
export const QUICK_VIEW_TRIGGER_ATTR = "data-quick-view-trigger";

interface QuickViewState {
  target: QuickViewTarget | null;
  /** Why Open left it here: every group was full. */
  full: boolean;
}

const useStore = create<QuickViewState>(() => ({ target: null, full: false }));

/** The same thing, whatever anchor it was asked at. */
function sameTarget(a: QuickViewTarget, b: QuickViewTarget): boolean {
  return a.kind === b.kind && a.org === b.org && a.team === b.team && a.path === b.path;
}

/** Shows `target` in the quick view, in place of what it showed; the same thing again closes
 *  it, so peeks never stack. */
export function peek(target: QuickViewTarget): void {
  const shown = useStore.getState().target;
  useStore.setState({ target: shown && sameTarget(shown, target) ? null : target, full: false });
}

/** {@link peek} for a resolved file. */
export function peekFile(file: Omit<QuickViewFile, "kind">): void {
  peek({ kind: "file", ...file });
}

/** {@link peekFile} for a path in team `teamKey`'s tiles (the nav's Files); false, peeking
 *  nothing, for a key with no team. */
export function peekTeamFile(teamKey: string, path: string): boolean {
  const { orgSlug: org, teamName: team } = parseTeamKey(teamKey);
  if (!team) return false;
  peekFile({ org, team, path });
  return true;
}

/** The nav's selection moved to `path`: while the quick view shows a file it shows this one
 *  instead (Finder's Quick Look follows the selection); with nothing peeked it does nothing. */
export function followPeek(teamKey: string, path: string): void {
  const shown = useStore.getState().target;
  if (shown?.kind !== "file" || shown.path === path) return;
  peekTeamFile(teamKey, path);
}

export function closeQuickView(): void {
  useStore.setState({ target: null, full: false });
}

/** Opens `target` where it belongs in one step, with no peek: focused where it is already open,
 *  else a new tab in the focused group. False when there are no tiles on screen. */
export function openDirect({ org, team, path, hash }: QuickViewTarget): boolean {
  return openTargetInTiles({ org, team, path }, { preview: false, ...(hash ? { hash } : {}) });
}

/** Opens what the quick view shows ({@link openDirect}) and closes it. When every group is
 *  full nothing opened, so it stays, saying so. */
export function openQuickView(): boolean {
  const { target } = useStore.getState();
  if (!target || !openDirect(target)) return false;
  // Nothing holds it after the open: every group was full (unknown is taken as opened).
  if (quickViewTargetHeld(target) === false) {
    useStore.setState({ full: true });
    return false;
  }
  closeQuickView();
  return true;
}

/** Whether a tile (or another window) holds `target` now; null when that can't be known (no
 *  team on screen, a path no tile can hold). */
export function quickViewTargetHeld(target: QuickViewTarget): boolean | null {
  const onScreen = getActiveTeamKey();
  const key = fileTileKeyOf(buildTeamKey(target.org, target.team), target.path);
  return onScreen && key ? liveCopyOf(onScreen, key) !== null : null;
}

/** Closes the quick view when it shows `file`: it just opened as a tile, so no second surface
 *  shows it. */
export function closeQuickViewOf(file: Omit<QuickViewFile, "kind" | "hash">): void {
  const shown = useStore.getState().target;
  if (shown && sameTarget(shown, { kind: "file", ...file })) closeQuickView();
}

export function useQuickViewFull(): boolean {
  return useStore((s) => s.full);
}

export function useQuickViewTarget(): QuickViewTarget | null {
  return useStore((s) => s.target);
}

export function quickViewTarget(): QuickViewTarget | null {
  return useStore.getState().target;
}
