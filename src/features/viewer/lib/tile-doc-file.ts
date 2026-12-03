// SPDX-License-Identifier: MIT
import { resolveFileSource } from "@/shared/lib/file-source";
import { join } from "@/shared/lib/path";
import { buildTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import {
  tilePrivateOverrideOf,
  useTilePrivateOverride,
  type PrivateOverride,
} from "./tile-private-override";

/** Whether `path` is a Markdown file: the files a tile draws as Markdown and can edit. */
export const isMarkdownFile = (path: string): boolean => /\.(md|markdown)$/i.test(path);

/** Whether `path` is an image a tile draws: PNG, JPEG, GIF, WebP or SVG. */
export const isImageFile = (path: string): boolean => /\.(png|jpe?g|gif|webp|svg)$/i.test(path);

/** Whether `path` is an Excalidraw drawing, which a tile draws on its editable canvas. */
export const isExcalidrawFile = (path: string): boolean => /\.excalidraw$/i.test(path);

/** A file tile's file, the content folder its links resolve from, and its team. */
export interface TileDocFile {
  filePath: string;
  teamContentPath: string;
  teamKey: string;
  /** The tile shows a private file that replaces the team's. */
  private: boolean;
}

/** A file tile's file and its team's content folder, on its own org's root (a file outside the
 *  content is its absolute path), which no team or
 *  org switch changes, or the private file and its folder while the tile shows its private
 *  override; null for another kind of key and until that root is known. */
export function useTileDocFile(tileKey: string): TileDocFile | null {
  const ref = tileRefOfKey(tileKey);
  const org = ref?.kind === "file" || ref?.kind === "path" ? ref.org : null;
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === org)?.org_root ?? "");
  const mine = useTilePrivateOverride(tileKey);
  return docFileOf(tileKey, orgRoot, mine);
}

/** `useTileDocFile` read once, outside a render: for a key an action acts on. */
export function readTileDocFile(tileKey: string): TileDocFile | null {
  const ref = tileRefOfKey(tileKey);
  if (ref?.kind !== "file" && ref?.kind !== "path") return null;
  const orgRoot = useOrgStore.getState().orgs.find((o) => o.slug === ref.org)?.org_root ?? "";
  return docFileOf(tileKey, orgRoot, tilePrivateOverrideOf(tileKey));
}

function docFileOf(
  tileKey: string,
  orgRoot: string,
  mine: PrivateOverride | null,
): TileDocFile | null {
  const ref = tileRefOfKey(tileKey);
  if ((ref?.kind !== "file" && ref?.kind !== "path") || !orgRoot) return null;
  const teamKey = buildTeamKey(ref.org, ref.team);
  // A file outside the team's content resolves its links from where the main viewer's would: a
  // context worktree's folder for a file in one, else the team's content.
  if (ref.kind === "path") {
    const teamContentPath = resolveFileSource(ref.path, {
      teamContentPath: pathToTeamContentDirSync(orgRoot, ref.team),
    }).contentRoot;
    return { filePath: ref.path, teamContentPath, teamKey, private: false };
  }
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
