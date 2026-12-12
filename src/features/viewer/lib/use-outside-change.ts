// SPDX-License-Identifier: MIT
/**
 * Notices a change to a file that this app did not make: the content watcher stamps each changed
 * file (`fileChangedAt`), and a stamp newer than the one seen at mount, that isn't the echo of an
 * own write, is an outside change (an agent's, or git's). It is recorded for the footer and the
 * conflict bar to read (`file-save-state.ts`).
 */
import { useEffect, useRef } from "react";

import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { noteOutsideChange } from "@/shared/tiling/file-save-state";

/** Records the outside changes to the file at `path` while the caller is mounted. */
export function useOutsideChangeWatcher(path: string | null): void {
  const stamp = useFileRefreshStore((s) => (path ? s.fileChangedAt[path] : undefined));
  const seen = useRef<{ path: string | null; stamp: number | undefined }>({ path, stamp });
  useEffect(() => {
    const prev = seen.current;
    seen.current = { path, stamp };
    // A new path, or a stamp already there when this mounted, is not a change.
    if (!path || prev.path !== path || stamp === undefined || stamp === prev.stamp) return;
    noteOutsideChange(path, stamp);
  }, [path, stamp]);
}

/** "just now" under a minute, then minutes, hours and days, as the footer says when it landed. */
export function agoLabel(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}
