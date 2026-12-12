// SPDX-License-Identifier: MIT
/**
 * The workspace view's Files, rooted at a workspace's own folder, with the team's whole context
 * one row away: `context` as a single folder at the top of `tree`, named `label`. Its rows are
 * the list's own, so peeking, opening and the file actions work there as anywhere in Files.
 */
import { samePath } from "@/shared/lib/path";

import type { DerivedPipelineTree } from "./types";

/** Files' tree: at the top of a workspace's own folder (`filesRoot`, not the team's `teamRoot`),
 *  with `context` above it ({@link withContextRoot}); otherwise as it is. */
export function filesTreeOf(
  tree: DerivedPipelineTree,
  context: DerivedPipelineTree | null,
  filesRoot: string,
  teamRoot: string,
  label: string,
): DerivedPipelineTree {
  const ownFolderTop = !samePath(filesRoot, teamRoot) && samePath(tree.absoluteDirPath, filesRoot);
  return context && ownFolderTop ? withContextRoot(tree, context, label) : tree;
}

export function withContextRoot(
  tree: DerivedPipelineTree,
  context: DerivedPipelineTree,
  label: string,
): DerivedPipelineTree {
  return { ...tree, subEpics: [{ ...context, dirName: label }, ...tree.subEpics] };
}
