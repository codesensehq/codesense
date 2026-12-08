// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from "react";

import { dirname } from "@/shared/lib/path";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { readDashboardTitle } from "./dashboard-entry";

const NO_TITLES: ReadonlyMap<string, string> = new Map();

/** The manifest title of each folder in `dirs` that holds a dashboard, by folder. Each folder is
 *  read once while it is listed; one with no manifest has no entry. */
export function useDashboardTitles(dirs: readonly string[]): ReadonlyMap<string, string> {
  const [titles, setTitles] = useState(NO_TITLES);
  const wanted = [...new Set(dirs)].sort().join("\n");
  useEffect(() => {
    let live = true;
    const list = wanted ? wanted.split("\n") : [];
    void Promise.all(list.map(async (dir) => [dir, await readDashboardTitle(dir)] as const)).then(
      (read) => {
        if (!live) return;
        const next = new Map<string, string>();
        for (const [dir, title] of read) if (title) next.set(dir, title);
        setTitles(next.size === 0 && titles.size === 0 ? titles : next);
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `titles` is only read to keep an empty result stable
  }, [wanted]);
  return titles;
}

/** The absolute folder of an HTML file's tile key: a team's content file by its org's root, or a
 *  file outside it by its own path. Null for any other key, and until the org's root is known. */
export function htmlDirOfKey(key: string, orgRoots: ReadonlyMap<string, string>): string | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind !== "file" && ref?.kind !== "path") return null;
  if (!/\.html?$/i.test(ref.path)) return null;
  if (ref.kind === "path") return dirname(ref.path);
  const root = orgRoots.get(ref.org);
  const folder = dirname(ref.path);
  if (!root || !folder) return null;
  return `${pathToTeamContentDirSync(root, ref.team)}/${folder}`;
}

/** The tab name a dashboard's page takes, by tile key: the manifest title of the folder an open
 *  HTML tab sits in, for a folder that holds a dashboard. Any other tab has none. */
export function useDashboardTabTitles(keys: readonly string[]): ReadonlyMap<string, string> {
  const orgs = useOrgStore((s) => s.orgs);
  const dirs = useMemo(() => {
    const roots = new Map(orgs.map((o) => [o.slug, o.org_root]));
    const byKey = new Map<string, string>();
    for (const key of keys) {
      const dir = htmlDirOfKey(key, roots);
      if (dir) byKey.set(key, dir);
    }
    return byKey;
  }, [keys, orgs]);
  const titles = useDashboardTitles([...dirs.values()]);
  return useMemo(() => {
    const byKey = new Map<string, string>();
    for (const [key, dir] of dirs) {
      const title = titles.get(dir);
      if (title) byKey.set(key, title);
    }
    return byKey;
  }, [dirs, titles]);
}
