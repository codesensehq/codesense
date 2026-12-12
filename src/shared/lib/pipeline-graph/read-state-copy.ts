// SPDX-License-Identifier: MIT
import type { ScanFailure, ScanFailureCause } from "./parse-scan-failure";
import type { ReadStateKind } from "./read-state";
import type { ScanProgress } from "./types";

/** Which list is reading: the team's context, or the person's private files. */
export type ReadSource = "team" | "private";
type ReadTone = "neutral" | "warning" | "danger";

export type ReadStatusCopy = {
  tone: ReadTone;
  title: string;
  detail?: string;
  /** A live count, never announced. */
  count?: string;
  action?: "Retry" | "Continue reading";
  /** What the action does, under it. */
  hint?: string;
  /** Takes the list's place instead of sitting over it. */
  block?: true;
};

/** A filtered list's last row while the read goes on. */
export const MORE_MATCHES_MAY_APPEAR = "More matches may appear";
/** An expanded folder's only row once the read stopped or failed before listing it. */
export const NOT_LISTED_YET = "Not listed yet";
/** The by-stage group of files not read yet. */
export const DETAILS_PENDING = "Details pending";
/** The failed folder's own row, before its Retry. */
export const FOLDER_READ_FAILED = "Couldn't read";

const NOUN: Record<ReadSource, string> = { team: "team context", private: "private files" };

const SHORT_CAUSE: Record<ScanFailureCause, string> = {
  missing: "Not found",
  permission: "Permission denied",
  disk: "Disk read error",
  crashed: "The scan stopped unexpectedly",
  timedOut: "Timed out",
  unknown: "Something went wrong",
};

const number = (n: number) => n.toLocaleString("en-US");

/** Why the read failed, in a sentence, by cause. Unknown and missing causes say something
 *  went wrong. */
const CAUSE_SENTENCE: Record<ScanFailureCause, (path: string, source: ReadSource) => string> = {
  missing: (path) => `The folder ${path} isn't there. It may have been moved or renamed.`,
  permission: (path) => `CodeSense isn't allowed to open ${path}. Check its permissions in Finder.`,
  disk: (path) => `CodeSense couldn't read ${path} from disk.`,
  crashed: () => "The scan stopped unexpectedly.",
  timedOut: (_, source) => `Reading ${NOUN[source]} timed out.`,
  unknown: (_, source) => `Something went wrong reading ${NOUN[source]}.`,
};

function causeSentence(source: ReadSource, failure: ScanFailure | null | undefined, root: string) {
  return CAUSE_SENTENCE[failure?.cause ?? "unknown"](failure?.path ?? root, source);
}

/** The status line's or block's words for a read state. */
export function readStatusCopy({
  kind,
  source,
  progress,
  stalled,
  slow,
  failure,
  rootPath,
  teamName,
}: {
  kind: ReadStateKind;
  source: ReadSource;
  progress?: ScanProgress;
  stalled?: boolean;
  /** A partial read has gone on past `SLOW_AFTER_MS`. */
  slow?: boolean;
  failure?: ScanFailure | null;
  /** The content folder, named when the error names none. */
  rootPath: string;
  teamName: string;
}): ReadStatusCopy {
  const read = progress ? progress.filesSeen - progress.filesPending : 0;
  switch (kind) {
    case "cold":
      return {
        tone: "neutral",
        title: `Reading ${NOUN[source]}…`,
        ...(progress ? { count: `${number(progress.filesSeen)} files` } : {}),
      };
    case "partial":
      return {
        tone: "neutral",
        title: slow ? "Still filling in" : "Filling in details",
        ...(slow ? { detail: "Large context. Filter covers what's read so far." } : {}),
        ...(progress ? { count: `${number(read)} / ${number(progress.filesSeen)}` } : {}),
      };
    case "stopped":
      return {
        tone: "warning",
        // While folders wait to be listed, the files seen undercount the whole.
        title:
          progress && progress.dirsPending === 0
            ? `Stopped at ${number(read)} of ${number(progress.filesSeen)} files`
            : `Stopped at ${number(read)} files`,
        detail: `${progress?.stopped || !stalled ? "Stopped after 2 minutes." : "No progress for 15 s."} The list is incomplete.`,
        action: "Continue reading",
      };
    case "failedEmpty":
      return {
        tone: "danger",
        title: `Couldn't read ${NOUN[source]}`,
        detail: causeSentence(source, failure, rootPath),
        action: "Retry",
        hint: "Retry looks for the folder again.",
        block: true,
      };
    case "failedPartway":
      return {
        tone: "danger",
        title: `Couldn't read ${failure?.path ?? NOUN[source]}`,
        detail: `${SHORT_CAUSE[failure?.cause ?? "unknown"]}. Everything else is shown.`,
        action: "Retry",
      };
    case "refreshFailed":
      return { tone: "warning", title: "Couldn't check for changes.", action: "Retry" };
    case "empty":
      return {
        tone: "neutral",
        title: `No files in ${teamName} yet`,
        detail: "Files you and your agents write show up here.",
        block: true,
      };
    case "refreshing":
      return { tone: "neutral", title: "Checking for changes…" };
  }
}
