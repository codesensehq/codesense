// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { deriveReadState, type ReadStateInput } from "./read-state";
import {
  DETAILS_PENDING,
  FOLDER_READ_FAILED,
  MORE_MATCHES_MAY_APPEAR,
  NOT_LISTED_YET,
  readStatusCopy,
} from "./read-state-copy";
import { parseScanFailure } from "./parse-scan-failure";
import type { DerivedPipelineTree, ScanProgress } from "./types";

const root = "/ctx/acme";

function tree(over: Partial<DerivedPipelineTree> = {}, stories = 1): DerivedPipelineTree {
  return {
    dirPath: "",
    dirName: "acme",
    absoluteDirPath: root,
    stories: Array.from({ length: stories }, (_, i) => ({
      fileName: `S-${i}.md`,
      filePath: `${root}/S-${i}.md`,
      storyId: `S-${i}`,
      status: "todo",
      title: `S ${i}`,
    })) as DerivedPipelineTree["stories"],
    docs: [],
    subEpics: [],
    orderError: null,
    mainDoc: null,
    ...over,
  };
}

const progress = (over: Partial<ScanProgress> = {}): ScanProgress => ({
  filesSeen: 104_318,
  filesPending: 43_114,
  dirsPending: 0,
  stopped: false,
  ...over,
});
const partial = tree({ progress: progress() });
const stoppedPartial = tree({ progress: progress({ stopped: true }) });
const complete = tree();
const emptyTree = tree({}, 0);

const base: ReadStateInput = {
  tree: null,
  partialTree: null,
  loading: false,
  error: null,
  stalled: false,
};

// One row per precedence rule, in order: the first match wins.
const table: [string, Partial<ReadStateInput>, ReturnType<typeof deriveReadState>][] = [
  [
    "error with a partial → failedPartway",
    { error: "x", partialTree: partial, tree: complete },
    { kind: "failedPartway", reading: false },
  ],
  [
    "error with a held tree and no partial → refreshFailed",
    { error: "x", tree: complete },
    { kind: "refreshFailed", reading: false },
  ],
  [
    "error with neither → failedEmpty (a stall with nothing read too)",
    { error: "x", stalled: true },
    { kind: "failedEmpty", reading: false },
  ],
  [
    "loading, not stalled, with a partial → partial",
    { loading: true, partialTree: partial },
    { kind: "partial", reading: true },
  ],
  [
    "loading over a held stopped tree → partial (Continue reading)",
    { loading: true, partialTree: stoppedPartial, tree: complete },
    { kind: "partial", reading: true },
  ],
  [
    "stalled with a partial → stopped",
    { loading: true, stalled: true, partialTree: partial },
    { kind: "stopped", reading: false },
  ],
  [
    "a partial that hit the limit → stopped",
    { partialTree: stoppedPartial, tree: complete },
    { kind: "stopped", reading: false },
  ],
  ["loading with neither → cold", { loading: true }, { kind: "cold", reading: true }],
  [
    "loading over a held tree → refreshing",
    { loading: true, tree: complete },
    { kind: "refreshing", reading: true },
  ],
  ["a complete tree with 0 files → empty", { tree: emptyTree }, { kind: "empty", reading: false }],
  ["a complete tree with files → null", { tree: complete }, { kind: null, reading: false }],
  ["nothing at all → null", {}, { kind: null, reading: false }],
];

describe("deriveReadState", () => {
  it.each(table)("%s", (_label, input, expected) => {
    expect(deriveReadState({ ...base, ...input })).toEqual(expected);
  });

  it("finds a file in a sub-folder, a doc or a main doc before calling a tree empty", () => {
    const nested = tree({ subEpics: [tree({ absoluteDirPath: `${root}/a` }, 1)] }, 0);
    expect(deriveReadState({ ...base, tree: nested }).kind).toBeNull();
    const withDoc = tree({ docs: [{ fileName: "a.md", filePath: `${root}/a.md` }] }, 0);
    expect(deriveReadState({ ...base, tree: withDoc }).kind).toBeNull();
  });

  it("a stall behind a complete tree keeps the list quiet", () => {
    expect(deriveReadState({ ...base, stalled: true, tree: complete }).kind).toBeNull();
  });
});

describe("readStatusCopy", () => {
  const team = {
    source: "team" as const,
    teamName: "acme",
    rootPath: "~/CodeSense/acme",
  };

  it("cold: the live files-seen count, en-US", () => {
    expect(
      readStatusCopy({ ...team, kind: "cold", progress: progress({ filesSeen: 18_240 }) }),
    ).toEqual({
      tone: "neutral",
      title: "Reading team context…",
      count: "18,240 files",
    });
    expect(readStatusCopy({ ...team, kind: "cold" })).toEqual({
      tone: "neutral",
      title: "Reading team context…",
    });
    expect(readStatusCopy({ ...team, source: "private", kind: "cold" }).title).toBe(
      "Reading private files…",
    );
  });

  it("partial and slow: parsed / found", () => {
    expect(readStatusCopy({ ...team, kind: "partial", progress: progress() })).toEqual({
      tone: "neutral",
      title: "Filling in details",
      count: "61,204 / 104,318",
    });
    expect(readStatusCopy({ ...team, kind: "partial", progress: progress(), slow: true })).toEqual({
      tone: "neutral",
      title: "Still filling in",
      detail: "Large context. Filter covers what's read so far.",
      count: "61,204 / 104,318",
    });
  });

  it("stopped: the stall and the 2-minute variants, `of N` only once every folder is listed", () => {
    const at = progress({ filesSeen: 104_318, filesPending: 31_918 });
    expect(readStatusCopy({ ...team, kind: "stopped", stalled: true, progress: at })).toEqual({
      tone: "warning",
      title: "Stopped at 72,400 of 104,318 files",
      detail: "No progress for 15 s. The list is incomplete.",
      action: "Continue reading",
    });
    expect(
      readStatusCopy({ ...team, kind: "stopped", progress: { ...at, stopped: true } }).detail,
    ).toBe("Stopped after 2 minutes. The list is incomplete.");
    expect(
      readStatusCopy({
        ...team,
        kind: "stopped",
        stalled: true,
        progress: { ...at, dirsPending: 3 },
      }).title,
    ).toBe("Stopped at 72,400 files");
  });

  it("failedEmpty: a sentence per cause, Retry · Copy details and the hint", () => {
    const block = (error: string, source: "team" | "private" = "team") =>
      readStatusCopy({
        ...team,
        source,
        kind: "failedEmpty",
        failure: parseScanFailure(error, null),
      });
    expect(
      block("Failed to read directory: /x/acme: No such file or directory (os error 2)"),
    ).toEqual({
      tone: "danger",
      title: "Couldn't read team context",
      detail: "The folder /x/acme isn't there. It may have been moved or renamed.",
      action: "Retry",
      hint: "Retry looks for the folder again.",
      block: true,
    });
    expect(block("Failed to read directory: Permission denied (os error 13)").detail).toBe(
      "CodeSense isn't allowed to open ~/CodeSense/acme. Check its permissions in Finder.",
    );
    expect(block("Failed to read content file: /x/acme/a.md").detail).toBe(
      "CodeSense couldn't read /x/acme/a.md from disk.",
    );
    expect(block("scan_pipeline_tree task panicked: boom").detail).toBe(
      "The scan stopped unexpectedly.",
    );
    expect(block("Reading team context timed out. Retry when the scan finishes.").detail).toBe(
      "Reading team context timed out.",
    );
    expect(block("boom").detail).toBe("Something went wrong reading team context.");
    expect(block("boom", "private")).toMatchObject({
      title: "Couldn't read private files",
      detail: "Something went wrong reading private files.",
    });
  });

  it("failedPartway: the folder and the short cause over the rows", () => {
    const failure = parseScanFailure(
      "Failed to read directory: /ctx/acme/reviews/2026-11: Permission denied (os error 13)",
      tree({
        subEpics: [
          tree({ dirPath: "reviews/2026-11", absoluteDirPath: `${root}/reviews/2026-11` }),
        ],
      }),
    );
    expect(readStatusCopy({ ...team, kind: "failedPartway", failure })).toEqual({
      tone: "danger",
      title: "Couldn't read reviews/2026-11",
      detail: "Permission denied. Everything else is shown.",
      action: "Retry",
    });
    expect(
      readStatusCopy({ ...team, kind: "failedPartway", failure: parseScanFailure("boom", null) }),
    ).toMatchObject({
      title: "Couldn't read team context",
      detail: "Something went wrong. Everything else is shown.",
    });
  });

  it("refreshFailed, empty and refreshing", () => {
    expect(readStatusCopy({ ...team, kind: "refreshFailed" })).toEqual({
      tone: "warning",
      title: "Couldn't check for changes.",
      action: "Retry",
    });
    expect(readStatusCopy({ ...team, kind: "empty" })).toEqual({
      tone: "neutral",
      title: "No files in acme yet",
      detail: "Files you and your agents write show up here.",
      block: true,
    });
    expect(readStatusCopy({ ...team, kind: "refreshing" })).toEqual({
      tone: "neutral",
      title: "Checking for changes…",
    });
  });

  it("names the row-level strings", () => {
    expect([MORE_MATCHES_MAY_APPEAR, NOT_LISTED_YET, DETAILS_PENDING, FOLDER_READ_FAILED]).toEqual([
      "More matches may appear",
      "Not listed yet",
      "Details pending",
      "Couldn't read",
    ]);
  });
});
