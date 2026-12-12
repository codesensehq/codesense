// SPDX-License-Identifier: MIT
import { parse } from "yaml";

import { basename } from "@/shared/lib/path";
import { readFile } from "@/tauri/commands";

/** The manifest's file name (the Rust side: `codesense_fs_core::DASHBOARD_MANIFEST_FILE`). */
const MANIFEST = "dashboard.yml";
const DEFAULT_ENTRY = "index.html";

/** A relative path that stays inside the folder, else null. */
function insideFolder(entry: unknown): string | null {
  if (typeof entry !== "string") return null;
  const path = entry.trim().replace(/\\/g, "/");
  if (!path || path.startsWith("/") || /^[a-z]:/i.test(path)) return null;
  // eslint-disable-next-line no-restricted-syntax -- a manifest's `entry:` is a `/`-delimited path in the folder, not a host path
  return path.split("/").some((part) => part === "..") ? null : path;
}

/** The folder's manifest, or null when it is missing, unreadable or not a mapping. */
async function readManifest(dir: string): Promise<{ entry?: unknown; title?: unknown } | null> {
  try {
    const manifest: unknown = parse(await readFile(`${dir}/${MANIFEST}`));
    return manifest && typeof manifest === "object" ? manifest : null;
  } catch {
    return null;
  }
}

/**
 * The page a dashboard folder opens: `entry:` in its `dashboard.yml` when that names a page inside
 * the folder, else `index.html`. The manifest is read when the row is clicked, not when it is
 * listed; one that is missing, unreadable or names no page opens `index.html`.
 */
export async function resolveDashboardEntry(dir: string): Promise<string> {
  const entry = insideFolder((await readManifest(dir))?.entry);
  return `${dir}/${entry ?? DEFAULT_ENTRY}`;
}

/**
 * What a dashboard folder is called: `title:` in its `dashboard.yml`, else the folder's name. Null
 * when the folder has no readable manifest, so it is not a dashboard.
 */
export async function readDashboardTitle(dir: string): Promise<string | null> {
  const manifest = await readManifest(dir);
  if (!manifest) return null;
  const title = typeof manifest.title === "string" ? manifest.title.trim() : "";
  return title || basename(dir);
}

/** The name of a dashboard folder, for its nav row: its manifest's `title:`, else the folder's name. */
export async function resolveDashboardTitle(dir: string): Promise<string> {
  return (await readDashboardTitle(dir)) ?? basename(dir);
}
