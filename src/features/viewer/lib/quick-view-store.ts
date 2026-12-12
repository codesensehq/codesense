// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";
import { create } from "zustand";

import { buildTeamKey, getActiveTeamKey, parseTeamKey } from "@/shared/lib/team-key";
import { tileKindOf, type TileKind } from "@/shared/tiling/tile-kinds";

import { openTargetInTiles } from "./open-target-in-tiles";
import { fileTileKeyOf, liveCopyOf, openChangeInTiles, openKeyInTiles } from "./tile-key-actions";

/** A file a click resolved: its team and absolute path, with the anchor it was asked at. */
export interface QuickViewFile {
  kind: "file";
  org: string;
  team: string;
  path: string;
  hash?: string;
  /** A changed file peeked from the nav's Changes: the repo its Changes are read against. */
  changes?: string;
  /** With `changes`, what the sheet shows (its Changes | File control): its Changes first. */
  mode?: "changes" | "file";
}

/** A tile that isn't a file, by its key (a built-in page such as Settings, the Inbox), drawn by
 *  its tile body; `label` names it in the header. */
export interface QuickViewTile {
  kind: "tile";
  key: string;
  label: string;
}

/** An agent, by its handle in its team. The Agents list hosts its frame, as it holds the agent's
 *  live row; the store only makes it the one thing the quick view shows. */
export interface QuickViewAgent {
  kind: "agent";
  teamKey: string;
  handle: string;
}

/** What the quick view can show. One shell for every kind, so a file and an agent feel the
 *  same: header, Open, Esc, ↵, and a second click on the same thing closes it. */
export type QuickViewTarget = QuickViewFile | QuickViewTile | QuickViewAgent;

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
  if (a.kind === "agent" || b.kind === "agent")
    return (
      a.kind === "agent" && b.kind === "agent" && a.teamKey === b.teamKey && a.handle === b.handle
    );
  if (a.kind === "tile" || b.kind === "tile") return tileKeyOfTarget(a) === tileKeyOfTarget(b);
  return a.org === b.org && a.team === b.team && a.path === b.path;
}

/** The tile key `target` opens as: its own for a tile, its file's for a file (null when no tile
 *  can hold the path). */
function tileKeyOfTarget(target: QuickViewFile | QuickViewTile): string | null {
  return target.kind === "tile"
    ? target.key
    : fileTileKeyOf(buildTeamKey(target.org, target.team), target.path);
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

/** {@link peekTeamFile} on the file's Changes against `repoPath`, as the nav's Changes list
 *  peeks a changed file. */
export function peekTeamChange(teamKey: string, path: string, repoPath: string): boolean {
  const { orgSlug: org, teamName: team } = parseTeamKey(teamKey);
  if (!team) return false;
  peekFile({ org, team, path, changes: repoPath, mode: "changes" });
  return true;
}

/** Switches a peeked changed file between its Changes and the file. */
export function setQuickViewMode(mode: "changes" | "file"): void {
  const shown = useStore.getState().target;
  if (shown?.kind === "file" && shown.changes) useStore.setState({ target: { ...shown, mode } });
}

/** The nav's selection moved to `path`: while the quick view shows a file it shows this one
 *  instead (Finder's Quick Look follows the selection); with nothing peeked it does nothing. */
export function followPeek(teamKey: string, path: string): void {
  const shown = useStore.getState().target;
  if (shown?.kind !== "file" || shown.path === path) return;
  // Following through the Changes list keeps showing Changes.
  if (shown.changes) peekTeamChange(teamKey, path, shown.changes);
  else peekTeamFile(teamKey, path);
}

export function closeQuickView(): void {
  useStore.setState({ target: null, full: false });
}

/** Opens `target` where it belongs in one step, with no peek: focused where it is already open,
 *  else a new tab in the focused group. False when there are no tiles on screen. */
export function openDirect(target: QuickViewFile | QuickViewTile): boolean {
  if (target.kind === "tile") {
    const onScreen = getActiveTeamKey();
    return !!onScreen && openKeyInTiles(onScreen, target.key);
  }
  const { org, team, path, hash } = target;
  // A peek of a file's Changes opens its tile on them, as a click in the nav's Changes does.
  if (target.changes && target.mode !== "file")
    return openChangeInTiles(buildTeamKey(org, team), target.changes, path, { preview: false });
  return openTargetInTiles({ org, team, path }, { preview: false, ...(hash ? { hash } : {}) });
}

/** Opens what the quick view shows ({@link openDirect}) and closes it. When every group is
 *  full nothing opened, so it stays, saying so. */
export function openQuickView(): boolean {
  const { target } = useStore.getState();
  // An agent's host opens it (its tab), as it holds the agent's live row.
  if (!target || target.kind === "agent" || !openDirect(target)) return false;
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
export function quickViewTargetHeld(target: QuickViewFile | QuickViewTile): boolean | null {
  const onScreen = getActiveTeamKey();
  const key = tileKeyOfTarget(target);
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

/** The tile key of what the quick view shows (a file's or a built-in's), or null: one read for
 *  anything that marks the thing being peeked, such as its tile's outline. */
export function usePeekedTileKey(): string | null {
  return useStore((s) =>
    s.target && s.target.kind !== "agent" ? tileKeyOfTarget(s.target) : null,
  );
}

export function useQuickViewTarget(): QuickViewTarget | null {
  return useStore((s) => s.target);
}

export function quickViewTarget(): QuickViewTarget | null {
  return useStore.getState().target;
}

/** The tile body kinds the quick view may draw: their state lives outside the body, so a second
 *  mount beside an open tile shows the same thing. A browser, a note or an agent holds its own
 *  live state by key, so it opens rather than peeks. */
const PEEKABLE: ReadonlySet<TileKind> = new Set<TileKind>(["page", "inbox"]);

/** Whether `key` can show in the quick view. */
export function canPeekTileKey(key: string): boolean {
  const kind = tileKindOf(key);
  return !!kind && PEEKABLE.has(kind);
}

/**
 * For a host that keeps the agent it shows in its own state (the Agents list, a dashboard row's
 * menu): while `agent` is set it is the one thing the quick view shows, and when anything else
 * replaces it (a file peek, another host's agent, the store closing it) `onLost` runs so the
 * host closes too. Clearing `agent` clears the store's target if it is still this agent.
 */
export function useHostedPeek(agent: QuickViewAgent | null, onLost: () => void): void {
  const lostRef = useRef(onLost);
  useEffect(() => {
    lostRef.current = onLost;
  });
  const teamKey = agent?.teamKey ?? null;
  const handle = agent?.handle ?? null;
  useEffect(() => {
    if (teamKey === null || handle === null) return;
    const mine: QuickViewAgent = { kind: "agent", teamKey, handle };
    const shown = useStore.getState().target;
    if (!shown || !sameTarget(shown, mine)) useStore.setState({ target: mine, full: false });
    const unsubscribe = useStore.subscribe((state) => {
      if (!state.target || !sameTarget(state.target, mine)) lostRef.current();
    });
    return () => {
      unsubscribe();
      const now = useStore.getState().target;
      if (now && sameTarget(now, mine)) useStore.setState({ target: null, full: false });
    };
  }, [teamKey, handle]);
}
