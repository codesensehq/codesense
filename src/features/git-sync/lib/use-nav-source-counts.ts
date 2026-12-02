// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from "react";
import { samePath } from "@/shared/lib/path";
import { createListenerGroup } from "@/shared/lib/tauri-listeners";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { CONTEXT_GIT_MOVED_EVENT, type ContextGitMovedPayload } from "@/tauri/events";
import { getPublishSet, readPrivateSourceListing } from "./publish-set-source";
import { useScheduledRead } from "./refresh-scheduler";
import { publishSetCount } from "./types";
import { useOrgRoot } from "./use-org-root";
import { useTeamContentPrefix } from "./scope-publish-set";

/**
 * The source menu's clone and Private counts, read while the menu is open: on open, once a
 * burst of edits in the clone settles, and when git moves in the clone (a stage, a commit, a
 * reverse-sync). Menu counts are read-only: listing a private source must never create its
 * baseline.
 */
export function useNavSourceCounts(open: boolean, repoPath: string, teamKey: string) {
  const root = useOrgRoot(repoPath);
  const prefix = useTeamContentPrefix(repoPath);
  const fileChanges = useFileRefreshStore((s) => s.fileRefreshKeys[repoPath] ?? 0);
  const [counts, setCounts] = useState<{ key: string; clone?: number; private?: number } | null>(
    null,
  );
  const read = useCallback(
    async (isCurrent: () => boolean) => {
      const org = parseTeamKey(teamKey).orgSlug;
      await Promise.all([
        getPublishSet(root, undefined, undefined, prefix)
          .then((set) => {
            if (isCurrent())
              setCounts((c) => ({
                ...(c?.key === teamKey ? c : {}),
                key: teamKey,
                clone: publishSetCount(set),
              }));
          })
          .catch(() => {}),
        readPrivateSourceListing(org)
          .then((listing) => {
            const entry = listing.management?.orgs.find((o) => o.org === org);
            if (isCurrent())
              setCounts((c) => ({
                ...(c?.key === teamKey ? c : {}),
                key: teamKey,
                private: entry?.tracked ? entry.uncommitted : undefined,
              }));
          })
          .catch(() => {}),
      ]);
    },
    [root, prefix, teamKey],
  );
  const { changedNow: gitMoved } = useScheduledRead(
    open ? `${teamKey}\n${root}\n${prefix ?? ""}` : null,
    read,
    { active: true, trigger: fileChanges },
  );

  useEffect(() => {
    if (!open || !root) return;
    const group = createListenerGroup();
    group.track(
      listenScoped<ContextGitMovedPayload>(CONTEXT_GIT_MOVED_EVENT, "every-window", (event) => {
        if (samePath(event.payload.repoPath, root)) gitMoved();
      }),
    );
    return () => group.dispose();
  }, [open, root, gitMoved]);

  return counts?.key === teamKey ? counts : null;
}
