// SPDX-License-Identifier: MIT
import { buildTeamKey } from "@/shared/lib/team-key";
import { teamContentPathFromEpicDocPath } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import { isExcalidrawFile } from "./tile-doc-file";
import { openFileInTiles } from "./tile-key-actions";

/**
 * Opens the canvas `apply_canvas` wrote at `path` as a preview tab of its team's tiles, leaving
 * keyboard focus where it is, since the user did not ask for it. Open already, it is shown where
 * it is. False for a path outside every team's content (a source repo's), with the tiles off or
 * every tile full: the canvas stays on disk and nothing else opens.
 */
export function openAppliedCanvas(path: string): boolean {
  if (!isExcalidrawFile(path)) return false;
  const content = teamContentPathFromEpicDocPath(path);
  if (!content) return false;
  const org = useOrgStore.getState().orgs.find((o) => path.startsWith(`${o.org_root}/`));
  if (!org) return false;
  return openFileInTiles(buildTeamKey(org.slug, content.team), path, undefined, {
    preview: true,
    focus: false,
  });
}
