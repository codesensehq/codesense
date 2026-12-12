// SPDX-License-Identifier: MIT
import { useState } from "react";

import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";
import type { FileRedline, PublishFile } from "@/features/git-sync/lib/types";

import {
  useSourceChangeset,
  useSourceCommitChangeset,
  useSourceCommitRedline,
  useSourceFileRedline,
} from "./use-source-diff";

export interface DiffSelection {
  /** The changed files of the picked row; null until they load. */
  files: PublishFile[] | null;
  loading: boolean;
  error: string | null;
  /** The file whose redline is shown: the explicit pick, else the first file. */
  file: string | null;
  selectFile: (path: string) => void;
  redline: FileRedline | null;
  redlineError: string | null;
}

/**
 * What a history row changed: `selected === null` is the working tree (current changes against
 * `baseRef`), a sha is that commit against its first parent. Commit data is read by sha through
 * the local commands only; a remote folder only has the working-tree side.
 */
export function useDiffSelection(
  repo: SourceRepo,
  selected: string | null,
  baseRef?: string,
  worktreeNonce = 0,
): DiffSelection {
  const working = selected === null;
  const cwd = repo.kind === "local" ? repo.cwd : "";
  const wt = useSourceChangeset(repo, baseRef, working, worktreeNonce);
  const commit = useSourceCommitChangeset(working ? "" : cwd, selected);
  const files = working ? wt.files : commit.files;

  const [picked, setPicked] = useState<string | null>(null);
  const [seen, setSeen] = useState<string | null>(selected);
  if (seen !== selected) {
    setSeen(selected);
    setPicked(null);
  }
  const file = picked ?? files?.[0]?.path ?? null;
  const renamedFrom = file ? files?.find((f) => f.path === file)?.renamedFrom : undefined;

  const wtRedline = useSourceFileRedline(
    repo,
    working ? file : null,
    renamedFrom,
    baseRef,
    worktreeNonce,
  );
  const commitRedline = useSourceCommitRedline(cwd, selected, working ? null : file, renamedFrom);
  const r = working ? wtRedline : commitRedline;

  return {
    files,
    loading: working ? wt.loading : commit.loading,
    error: working ? wt.error : commit.error,
    file,
    selectFile: setPicked,
    redline: r.redline,
    redlineError: r.error,
  };
}
