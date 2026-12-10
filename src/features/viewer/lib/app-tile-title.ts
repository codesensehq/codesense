// SPDX-License-Identifier: MIT
/**
 * An app tile: an HTML file in an app package, `apps/<app>/tiles/<tile>.html`, held by one key,
 * `app:private:<org>/<app>/<tile>` or `app:team:<org>:<team>/<app>/<tile>`, however its file was
 * opened (`appTileKeyOf` turns a `doc:` or `docpath:` key of the page into it). Its tab never shows
 * the file's name, extension or folder: it reads `<app title> <tile title>` from the package's
 * `app.yaml` ("Gmail Inbox"), the app title alone for a tile with no title, and until the
 * manifest is read, the app's id in title case.
 */
import { useEffect, useSyncExternalStore } from "react";
import { parse } from "yaml";

import { hasMod, type ModifierState } from "@/shared/lib/shortcuts/keystroke";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileKeyOf, tileRefOfKey, type AppTileRef } from "@/shared/tiling/tile-kinds";
import { readFile, resolveAppTile, type ResolvedAppTile } from "@/tauri/commands";

/** Where an app tile sits: its package folder (relative to its team's content for a content file),
 *  its app's id and its file within the package. */
export type AppTilePath = { packageDir: string; app: string; file: string };

const APP_TILE = /^(.*?)(?:^|\/)apps\/([^/]+)\/tiles\/([^/]+\.html?)$/i;

/** The app tile `path` names, or null for a path outside an app package. */
export function appTileOfPath(path: string): AppTilePath | null {
  const match = APP_TILE.exec(path.replace(/\\/g, "/"));
  if (!match) return null;
  const [, before, app, file] = match as unknown as [string, string, string, string];
  const packageDir = `${before ? `${before}/` : ""}apps/${app}`;
  return { packageDir, app, file: `tiles/${file}` };
}

/** An app's id as a name: `github-prs` reads "Github Prs". */
export function appIdTitle(app: string): string {
  return app
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The tab name a manifest gives the tile at `file`: its app's title (else its id in title case),
 *  then the tile's own title when it has one. */
export function appTileTitle(manifest: unknown, app: string, file: string): string {
  const m = manifest && typeof manifest === "object" ? (manifest as Record<string, unknown>) : {};
  const appTitle = text(m.title) || appIdTitle(app);
  const tiles = Array.isArray(m.tiles) ? (m.tiles as unknown[]) : [];
  const tile = tiles.find(
    (t) => !!t && typeof t === "object" && text((t as Record<string, unknown>).file) === file,
  ) as Record<string, unknown> | undefined;
  const tileTitle = text(tile?.title);
  return tileTitle ? `${appTitle} ${tileTitle}` : appTitle;
}

/** A Private page's path: `…/users/<id>/scratch/orgs/<org>/content/apps/<app>/tiles/<tile>.html`,
 *  an org one or two segments (`apps::tile_key::private_key_of_path`). */
const PRIVATE_APP_PAGE =
  /\/users\/[^/]+\/scratch\/orgs\/([^/]+(?:\/[^/]+)?)\/content\/apps\/([^/]+)\/tiles\/([^/]+)\.html$/;
/** A team page's path in its content: `apps/<app>/tiles/<tile>.html`. */
const TEAM_APP_PAGE = /^apps\/([^/]+)\/tiles\/([^/]+)\.html$/;

/** The app tile key a `doc:` or `docpath:` key names when its file is an app's tile; null for any
 *  other key, which keeps its own identity. The Rust side is `apps::tile_key::canonical_key`. */
export function appTileKeyOf(key: string): string | null {
  const ref = tileRefOfKey(key);
  let app: AppTileRef | null = null;
  if (ref?.kind === "file") {
    const [, name, tile] = TEAM_APP_PAGE.exec(ref.path) ?? [];
    if (tile) app = { kind: "app", scope: "team", org: ref.org, team: ref.team, app: name, tile };
  } else if (ref?.kind === "path") {
    const [, org, name, tile] = PRIVATE_APP_PAGE.exec(ref.path.replace(/\\/g, "/")) ?? [];
    if (tile) app = { kind: "app", scope: "private", org, app: name, tile };
  }
  if (!app) return null;
  const canonical = tileKeyOf(app);
  return tileRefOfKey(canonical) ? canonical : null;
}

/** Each app tile key's page and name once resolved, and the keys being resolved. */
const resolved = new Map<string, ResolvedAppTile>();
const resolving = new Set<string>();

function resolveOnce(key: string): void {
  if (resolved.has(key) || resolving.has(key)) return;
  resolving.add(key);
  void resolveAppTile(key).then(
    (tile) => {
      resolved.set(key, tile);
      changed();
    },
    () => resolving.delete(key),
  );
}

/** An app tile key's page, content folder and name once resolved; null before, and for any
 *  other key. Asks once. */
export function useResolvedAppTile(key: string | null): ResolvedAppTile | null {
  useAppTileTitles();
  useEffect(() => {
    if (key && tileRefOfKey(key)?.kind === "app") resolveOnce(key);
  }, [key]);
  return key ? (resolved.get(key) ?? null) : null;
}

/** `useResolvedAppTile` read once, outside a render. */
export function readResolvedAppTile(key: string): ResolvedAppTile | null {
  return resolved.get(key) ?? null;
}

/** Names read from manifests, by manifest path, and the manifests being read. */
const readTitles = new Map<string, string>();
const reading = new Set<string>();
let rev = 0;
const listeners = new Set<() => void>();
function changed(): void {
  rev += 1;
  for (const listener of listeners) listener();
}

/** The app tile a tile key names: a team's content file or a file outside it. */
function appTileOfKey(key: string): AppTilePath | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind !== "file" && ref?.kind !== "path") return null;
  return appTileOfPath(ref.path);
}

/** The absolute `app.yaml` of an app tile's key; null until its org's root is known. */
function manifestPathOfKey(key: string): string | null {
  const ref = tileRefOfKey(key);
  const tile = appTileOfKey(key);
  if (!tile || (ref?.kind !== "file" && ref?.kind !== "path")) return null;
  if (ref.kind === "path") return `${tile.packageDir}/app.yaml`;
  const root = useOrgStore.getState().orgs.find((o) => o.slug === ref.org)?.org_root;
  return root ? `${pathToTeamContentDirSync(root, ref.team)}/${tile.packageDir}/app.yaml` : null;
}

/** Reads the manifest of an app tile once; a name read wakes every tab bar (`useAppTileTitles`). */
function readTitle(manifest: string, tile: AppTilePath): void {
  const at = `${manifest}#${tile.file}`;
  if (reading.has(at)) return;
  reading.add(at);
  void readFile(manifest).then(
    (text) => {
      readTitles.set(at, appTileTitle(parse(text), tile.app, tile.file));
      changed();
    },
    () => {},
  );
}

/** An app tile's tab name by its key alone: the manifest's once read, else the app's id in title
 *  case, and its manifest is read for next time. Null for a key that is not an app tile's. */
export function appTileNameOfKey(key: string): string | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind === "app") {
    resolveOnce(key);
    return resolved.get(key)?.title ?? appIdTitle(ref.app);
  }
  const tile = appTileOfKey(key);
  if (!tile) return null;
  const manifest = manifestPathOfKey(key);
  if (!manifest) return appIdTitle(tile.app);
  const title = readTitles.get(`${manifest}#${tile.file}`);
  if (title) return title;
  readTitle(manifest, tile);
  return appIdTitle(tile.app);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A count that moves each time an app's manifest is read, so a tab bar that names tabs with
 *  `tabFaceOfKey` names them again. */
export function useAppTileTitles(): number {
  return useSyncExternalStore(subscribe, () => rev);
}

/** Reloads asked of each app tile, by key: its frame loads its page again from the package and
 *  keeps its instance settings, which the host holds by instance. */
const reloads = new Map<string, number>();

/** Reloads the app tile `key`: ⋯ → Reload, or ⌘R while it is focused. */
export function reloadAppTile(key: string): void {
  reloads.set(key, (reloads.get(key) ?? 0) + 1);
  changed();
}

/** How many times the app tile `key` was reloaded: its frame remounts each time it moves. */
export function useAppTileReloads(key: string): number {
  useAppTileTitles();
  return reloads.get(key) ?? 0;
}

/** Whether a key is ⌘R (Ctrl+R elsewhere), with no Shift or Alt. */
export const isReloadChord = (
  key: { key: string; shiftKey?: boolean; altKey?: boolean } & ModifierState,
): boolean => hasMod(key) && !key.shiftKey && !key.altKey && key.key.toLowerCase() === "r";
