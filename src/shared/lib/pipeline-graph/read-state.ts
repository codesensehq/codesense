// SPDX-License-Identifier: MIT
import type { ScanFailure } from "./parse-scan-failure";
import type { ReadSource } from "./read-state-copy";
import type { DerivedPipelineTree, ScanProgress } from "./types";

/** What the file list says about its read, beyond the rows themselves. */
export type ReadStateKind =
  | "cold"
  | "partial"
  | "stopped"
  | "failedEmpty"
  | "failedPartway"
  | "refreshFailed"
  | "empty"
  | "refreshing";

export type ReadStateInput = {
  /** The last complete tree, or a stopped one stripped of its unread rows. */
  tree: DerivedPipelineTree | null | undefined;
  /** The raw latest partial, or the raw stopped tree. */
  partialTree: DerivedPipelineTree | null | undefined;
  loading: boolean;
  error: string | null;
  stalled: boolean | undefined;
};

export type ReadState = {
  kind: ReadStateKind | null;
  /** A read is moving: rows may still arrive. */
  reading: boolean;
};

/** A read state the file list shows, with what its status line and rows need. */
export type NavReadState = ReadState & {
  kind: ReadStateKind;
  progress?: ScanProgress;
  stalled: boolean;
  /** The parsed error, on a failed state. */
  failure: ScanFailure | null;
  source: ReadSource;
  /** Retry, and Continue reading: the hook's `refetch`. */
  retry: () => void;
};

/** The cold line waits this long, so a warm open shows nothing. */
export const COLD_AFTER_MS = 300;
/** A refresh over a held list says so only after this long. */
export const REFRESHING_AFTER_MS = 1_000;
/** A partial read this long says it is a large context. */
export const SLOW_AFTER_MS = 10_000;

function hasAnyFile(tree: DerivedPipelineTree): boolean {
  const stack = [tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.stories.length > 0 || (node.docs?.length ?? 0) > 0 || node.mainDoc) return true;
    stack.push(...node.subEpics);
  }
  return false;
}

/** The file list's read state, from the pipeline tree hook's fields. The first rule that matches wins. */
export function deriveReadState({
  tree,
  partialTree,
  loading,
  error,
  stalled,
}: ReadStateInput): ReadState {
  const kind = ((): ReadStateKind | null => {
    if (error !== null) {
      if (partialTree) return "failedPartway";
      return tree ? "refreshFailed" : "failedEmpty";
    }
    if (loading && !stalled && partialTree) return "partial";
    // A stall behind a complete tree is a background refresh: the list it shows is whole.
    if ((stalled && (partialTree || !tree)) || partialTree?.progress?.stopped) return "stopped";
    if (loading) return tree ? "refreshing" : "cold";
    if (tree && !tree.progress && !hasAnyFile(tree)) return "empty";
    return null;
  })();
  return { kind, reading: loading && !stalled && error === null };
}
