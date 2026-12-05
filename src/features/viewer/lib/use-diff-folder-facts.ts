// SPDX-License-Identifier: MIT
/**
 * What a diff's header says about its folder beyond the changes: the branch HEAD is on and the
 * base the changes are read against. Both come from local refs only (the commit graph's HEAD
 * decoration, the repo's default start point); a folder on another machine says neither.
 */
import { useEffect, useState } from "react";

import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";
import { sourceCommitGraph } from "@/features/git-sync/lib/source-redline-source";
import { storyDefaultStartPoint } from "@/tauri/commands";

export interface DiffFolderFacts {
  /** The local branch HEAD is on, "detached" when none, null while unknown. */
  branch: string | null;
  base: string | null;
}

const NONE: DiffFolderFacts = { branch: null, base: null };
/** How far down the graph HEAD's commit is looked for. */
const GRAPH_WINDOW = 200;

/** The branch of the graph's HEAD commit: its local ref, else "detached". */
export function branchOfGraph(
  entries: readonly { refs: readonly { name: string; kind: string }[] }[],
): string | null {
  const head = entries.find((e) => e.refs.some((r) => r.kind === "head"));
  if (!head) return null;
  return head.refs.find((r) => r.kind === "local")?.name ?? "detached";
}

const startPointLabel = (ref: string) => ref.replace(/^refs\/(?:remotes|heads)\//, "");

export function useDiffFolderFacts(
  repo: SourceRepo | null,
  enabled: boolean,
  nonce: number,
): DiffFolderFacts {
  const cwd = repo?.kind === "local" ? repo.cwd : null;
  const [facts, setFacts] = useState<{ cwd: string; facts: DiffFolderFacts } | null>(null);
  useEffect(() => {
    if (!cwd || !enabled) return;
    let cancelled = false;
    void Promise.all([
      sourceCommitGraph(cwd, GRAPH_WINDOW).then(branchOfGraph, () => null),
      storyDefaultStartPoint(cwd, null).then(startPointLabel, () => null),
    ]).then(([branch, base]) => {
      if (!cancelled) setFacts({ cwd, facts: { branch, base } });
    });
    return () => {
      cancelled = true;
    };
  }, [cwd, enabled, nonce]);
  return facts && facts.cwd === cwd ? facts.facts : NONE;
}
