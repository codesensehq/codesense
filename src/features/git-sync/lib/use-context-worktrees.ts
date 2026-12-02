// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import { useWindowVisible } from "@/shared/hooks/use-window-focused";
import type { ContextWorktreeInfo } from "@/tauri/commands";
import { getPublishSet } from "./publish-set-source";
import { useScheduledRead } from "./refresh-scheduler";
import { publishSetCount } from "./types";

/** Worktree count reads in flight at once: each one diffs a whole checkout. */
const COUNT_READ_SLOTS = 2;
/** No event reports an edit inside a context worktree, so an open menu re-reads this often. */
const OPEN_MENU_POLL_MS = 60_000;

export function useContextWorktrees(teamKey: string) {
  const rows = useWorktreeRosterStore((s) => s.rows);
  return useMemo(
    () =>
      rows?.filter(
        (r): r is ContextWorktreeInfo =>
          r.kind === "context" && `${r.orgSlug}:${r.team}` === teamKey,
      ) ?? [],
    [rows, teamKey],
  );
}

/** Runs tasks with at most `slots` of them started and not yet settled. */
function createLimiter(slots: number) {
  let free = slots;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((resume) => waiting.push(resume));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

/**
 * The source menu's context worktrees with their change counts. While `open`, the roster is
 * reloaded once and the counts are read on open, when a worktree is added, removed or moved,
 * and every minute while the window is visible; never while closed or hidden.
 */
export function useContextSourceOptions(
  teamKey: string,
  orgRoot: string | null,
  prefix: string | null,
  open: boolean,
) {
  const worktrees = useContextWorktrees(teamKey);
  const visible = useWindowVisible();
  // Counts belong to the root and prefix they were read under; a new one starts empty.
  const scope = `${orgRoot}\n${prefix ?? ""}`;
  const [counts, setCounts] = useState<{ scope: string; byId: Record<string, number> }>({
    scope,
    byId: {},
  });
  const limit = useRef(createLimiter(COUNT_READ_SLOTS)).current;

  useEffect(() => {
    if (open) void useWorktreeRosterStore.getState().reload();
  }, [open]);

  // A reload that only changes a branch or a session keeps every count where it is.
  const membership = worktrees.map((w) => `${w.id}\t${w.path}`).join("\n");
  const sourceKey =
    open && visible && orgRoot && worktrees.length > 0
      ? `${orgRoot}\n${prefix ?? ""}\n${membership}`
      : null;
  const read = useCallback(
    async (isCurrent: () => boolean) => {
      if (!orgRoot) return;
      await Promise.all(
        worktrees.map((row) =>
          limit(async () => {
            if (!isCurrent()) return;
            const set = await getPublishSet(orgRoot, undefined, undefined, prefix, row.id).catch(
              () => null,
            );
            if (set && isCurrent())
              setCounts((c) => ({
                scope,
                byId: { ...(c.scope === scope ? c.byId : {}), [row.id]: publishSetCount(set) },
              }));
          }),
        ),
      );
    },
    [limit, orgRoot, prefix, scope, worktrees],
  );
  useScheduledRead(sourceKey, read, { active: true, pollMs: OPEN_MENU_POLL_MS });

  return {
    sources: worktrees.map((w) => ({
      id: w.id,
      name: w.name,
      branch: w.branch,
      count: counts.scope === scope ? counts.byId[w.id] : undefined,
    })),
  };
}
