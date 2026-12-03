// SPDX-License-Identifier: MIT
import type { DerivedPipelineTree } from "./types";

/**
 * `tree` without the rows a streaming scan hasn't read yet: pending docs, a
 * pending main doc and pending dirs. The root's `progress` stays.
 */
export function withoutPendingRows(tree: DerivedPipelineTree): DerivedPipelineTree {
  return {
    ...tree,
    docs: tree.docs?.filter((doc) => !doc.pending),
    mainDoc: tree.mainDoc?.pending ? null : tree.mainDoc,
    subEpics: tree.subEpics.filter((dir) => !dir.pending).map(withoutPendingRows),
  };
}
