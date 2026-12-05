// SPDX-License-Identifier: MIT
import { parse } from "yaml";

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

/**
 * The page a dashboard folder opens: `entry:` in its `dashboard.yml` when that names a page inside
 * the folder, else `index.html`. The manifest is read when the row is clicked, not when it is
 * listed; one that is missing, unreadable or names no page opens `index.html`.
 */
export async function resolveDashboardEntry(dir: string): Promise<string> {
  const fallback = `${dir}/${DEFAULT_ENTRY}`;
  try {
    const manifest = parse(await readFile(`${dir}/${MANIFEST}`)) as { entry?: unknown } | null;
    const entry = insideFolder(manifest?.entry);
    return entry ? `${dir}/${entry}` : fallback;
  } catch {
    return fallback;
  }
}
