// SPDX-License-Identifier: MIT
import type { DerivedPipelineTree } from "./types";

/**
 * How the scanner's errors start (`pipeline_scanner/walk.rs`, `pipeline_scanner.rs`). They are a
 * contract with the Rust side: `parse-scan-failure.test.ts` fails if the scanner rewords them.
 */
export const SCAN_FAILURE_PREFIXES = {
  directory: "Failed to read directory: ",
  contentFile: "Failed to read content file: ",
} as const;

export type ScanFailureCause =
  | "missing"
  | "permission"
  | "disk"
  | "crashed"
  | "timedOut"
  | "unknown";

export type ScanFailure = {
  cause: ScanFailureCause;
  /** The held tree's folder the failure is in, when one matches. */
  absoluteDirPath: string | null;
  /** That folder relative to the content root. */
  dirPath: string | null;
  /** The path a sentence names: the matched folder, else the error's own path. */
  path: string | null;
  /** The error as the scanner sent it, for Copy details. */
  raw: string;
};

// `: <io error> (os error N)` at the very end. The io message never holds a `:`, so a path that
// does is never cut.
const OS_TAIL = /: ([^:]*) \(os error -?\d+\)$/;
// The stall frame (`CONTENT_SCAN_TIMED_OUT`) and the hook's bootstrap deadline.
const TIMED_OUT = /^(?:Reading|Loading) team context timed out\./;
const CRASHED = /^\S+ task (?:panicked|cancelled): /;

function causeOf(error: string, tail: string | undefined): ScanFailureCause {
  if (TIMED_OUT.test(error)) return "timedOut";
  if (CRASHED.test(error)) return "crashed";
  if (tail !== undefined) {
    if (/no such file|cannot find/i.test(tail)) return "missing";
    if (/permission denied|not permitted|access is denied/i.test(tail)) return "permission";
    return "disk";
  }
  // A content file the scanner couldn't read carries no io error.
  if (error.startsWith(SCAN_FAILURE_PREFIXES.contentFile)) return "disk";
  return "unknown";
}

/** `path` is `dir` or inside it. */
function within(path: string, dir: string): boolean {
  if (!dir || !path.startsWith(dir)) return false;
  const next = path.charAt(dir.length);
  return next === "" || next === "/" || next === "\\";
}

/** The deepest folder of `tree` that holds `path`. */
function deepestDir(
  tree: DerivedPipelineTree | null | undefined,
  path: string,
): DerivedPipelineTree | null {
  let best: DerivedPipelineTree | null = null;
  const stack = tree ? [tree] : [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!within(path, node.absoluteDirPath)) continue;
    if (!best || node.absoluteDirPath.length > best.absoluteDirPath.length) best = node;
    stack.push(...node.subEpics);
  }
  return best;
}

/**
 * Read a failed scan's error: its cause, and the folder of `held` it names. A directory failure
 * names its folder, a content file failure the file's parent. Never throws.
 */
export function parseScanFailure(
  error: string,
  held: DerivedPipelineTree | null | undefined,
): ScanFailure {
  const tailMatch = OS_TAIL.exec(error);
  const cause = causeOf(error, tailMatch?.[1]);
  const prefix = [SCAN_FAILURE_PREFIXES.directory, SCAN_FAILURE_PREFIXES.contentFile].find((p) =>
    error.startsWith(p),
  );
  const named = prefix
    ? error.slice(prefix.length, tailMatch ? tailMatch.index : error.length)
    : "";
  const dir = named ? deepestDir(held, named) : null;
  return {
    cause,
    absoluteDirPath: dir?.absoluteDirPath ?? null,
    dirPath: dir ? dir.dirPath : null,
    path: dir ? dir.dirPath || null : named || null,
    raw: error,
  };
}
