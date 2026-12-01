// SPDX-License-Identifier: MIT
import { join } from "@/shared/lib/path";
import { buildTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { useTilePrivateOverride } from "./tile-private-override";

/** A file tile's file, the content folder its links resolve from, and its team. */
export interface TileDocFile {
  filePath: string;
  teamContentPath: string;
  teamKey: string;
  /** The tile shows a private file that replaces the team's. */
  private: boolean;
}

/** A file tile's file and its team's content folder, on its own org's root, which no team or
 *  org switch changes, or the private file and its folder while the tile shows its private
 *  override; null for another kind of key and until that root is known. */
export function useTileDocFile(tileKey: string): TileDocFile | null {
  const ref = tileRefOfKey(tileKey);
  const org = ref?.kind === "file" ? ref.org : null;
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === org)?.org_root ?? "");
  const mine = useTilePrivateOverride(tileKey);
  if (ref?.kind !== "file" || !orgRoot) return null;
  const teamKey = buildTeamKey(ref.org, ref.team);
  if (mine?.shown)
    return { filePath: mine.path, teamContentPath: mine.contentRoot, teamKey, private: true };
  const teamRoot = pathToTeamContentDirSync(orgRoot, ref.team);
  return {
    filePath: join(teamRoot, ref.path),
    teamContentPath: teamRoot,
    teamKey,
    private: false,
  };
}
