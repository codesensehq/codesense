// SPDX-License-Identifier: MIT
/**
 * The installed apps' tiles the + menus list, per team: read when a menu opens, and again while
 * one is open whenever content under `apps/` changes, so an app installed or removed shows at
 * once. Kept per team, so a reopened menu shows the last list while the new read lands.
 */
import { useEffect, useSyncExternalStore } from "react";

import { createListenerGroup } from "@/shared/lib/tauri-listeners";
import { parseTeamKey } from "@/shared/lib/team-key";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { listAppTiles, type InstalledAppTile } from "@/tauri/commands";
import {
  CONTEXT_FILE_CHANGE_EVENT,
  CONTEXT_INDEX_CHANGED_EVENT,
  type ContextFileChangePayload,
  type ContextIndexChangedPayload,
} from "@/tauri/events";

const NONE: readonly InstalledAppTile[] = [];
const lists = new Map<string, readonly InstalledAppTile[]>();
const listeners = new Set<() => void>();
let rev = 0;

function changed(): void {
  rev += 1;
  for (const listener of listeners) listener();
}

/** Reads `teamKey`'s app tiles; a read that fails keeps the last list. */
export function readInstalledAppTiles(teamKey: string): Promise<void> {
  const { orgSlug, teamName } = parseTeamKey(teamKey);
  if (!orgSlug) return Promise.resolve();
  return listAppTiles(orgSlug, teamName || null).then(
    (tiles) => {
      lists.set(teamKey, tiles);
      changed();
    },
    () => {},
  );
}

/** A changed path in an app package: `apps/<app>/…` in a team's or the Private content. */
const inApps = (path: string | undefined) => !!path && /(^|[/\\])apps[/\\]/.test(path);

/** The open menus' teams, each with how many menus show it. */
const open = new Map<string, number>();
let events: ReturnType<typeof createListenerGroup> | null = null;

function rereadOpen(): void {
  for (const teamKey of open.keys()) void readInstalledAppTiles(teamKey);
}

function watch(teamKey: string): () => void {
  open.set(teamKey, (open.get(teamKey) ?? 0) + 1);
  if (!events) {
    events = createListenerGroup();
    events.track(
      listenScoped<ContextIndexChangedPayload>(CONTEXT_INDEX_CHANGED_EVENT, "every-window", (e) => {
        if (e.payload.truncated || e.payload.paths.some(inApps)) rereadOpen();
      }),
    );
    events.track(
      listenScoped<ContextFileChangePayload>(CONTEXT_FILE_CHANGE_EVENT, "every-window", (e) => {
        if (inApps(e.payload.file_path)) rereadOpen();
      }),
    );
  }
  return () => {
    const left = (open.get(teamKey) ?? 1) - 1;
    if (left > 0) open.set(teamKey, left);
    else open.delete(teamKey);
    if (open.size === 0) {
      events?.dispose();
      events = null;
    }
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `teamKey`'s installed app tiles, read on mount (a menu opening) and on every change to an app
 *  package while mounted. Empty until the first read lands. */
export function useInstalledAppTiles(teamKey: string): readonly InstalledAppTile[] {
  useSyncExternalStore(subscribe, () => rev);
  useEffect(() => {
    void readInstalledAppTiles(teamKey);
    return watch(teamKey);
  }, [teamKey]);
  return lists.get(teamKey) ?? NONE;
}

/** Forgets every list, for tests. */
export function resetInstalledAppTilesForTests(): void {
  lists.clear();
  open.clear();
  events?.dispose();
  events = null;
  changed();
}
