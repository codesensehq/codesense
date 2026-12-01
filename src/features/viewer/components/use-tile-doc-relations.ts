// SPDX-License-Identifier: MIT
import { useMemo } from "react";

import { derivedTreeToReactFlow } from "@/shared/lib/pipeline-graph/derived-tree-to-react-flow";

import { computeDocRelations } from "../lib/doc-relations";
import { useTeamTree } from "../lib/team-surface-store";
import type { TileDocFile } from "../lib/tile-doc-file";

/** A file tile's relations, from its team's published tree (none until that team's view has
 *  scanned it), and the tree they came from. */
export function useTileDocRelations(file: TileDocFile) {
  const tree = useTeamTree(file.teamKey);
  const nodes = useMemo(() => (tree ? derivedTreeToReactFlow(tree).nodes : []), [tree]);
  const relations = useMemo(
    () => computeDocRelations(nodes, file.filePath, file.teamContentPath),
    [nodes, file.filePath, file.teamContentPath],
  );
  return { tree, relations };
}
