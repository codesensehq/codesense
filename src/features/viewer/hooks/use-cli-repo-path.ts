// SPDX-License-Identifier: MIT
import { useMemo } from "react";

import { buildSyntheticRepoPathFromPrompt } from "@/shared/lib/build-synthetic-repo";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useActiveWorkspaceId } from "../lib/cli-workspace/store/terminal-selectors";

/** The synthetic repo key rooting a team's terminals: its focused workspace's own repo (a
 *  slug-less epic workspace has none). */
export function useCliRepoPath(teamKey: string | null): string {
  const activeWorkspaceId = useActiveWorkspaceId(teamKey ?? "");
  const sourceRepoSlug = useViewerStore((s) =>
    teamKey
      ? s.workspaces[teamKey]?.find((w) => w.id === activeWorkspaceId)?.sourceRepoSlug
      : undefined,
  );
  return useMemo(
    () =>
      teamKey && sourceRepoSlug
        ? (buildSyntheticRepoPathFromPrompt({ teamKey, sourceRepoSlug }) ?? "")
        : "",
    [teamKey, sourceRepoSlug],
  );
}
