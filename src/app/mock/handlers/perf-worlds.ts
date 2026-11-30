// SPDX-License-Identifier: MIT
import { MOCK_ORG_SLUG, MOCK_TEAM_NAME, TEAM_CONTENT_PATH } from "../fixtures";
import type { HandlerRegistry } from "../mock-router";
import type { DerivedPipelineTree, StoryRef } from "@/shared/lib/pipeline-graph/types";

/**
 * The perf baseline's mock worlds (`tests/e2e-mock/perf-baseline.spec.ts`), each opt-in by query:
 * `?perf=tiles12` boots 12 workspaces tiled 4 × 3 in the workspace mosaic (seeded by
 * `terminal-layout.ts`), `?perf=nav5k` answers `scan_pipeline_tree` with a team content tree of
 * exactly 5,000 file rows in nested folders, and `?perf=nav100k` with one of exactly 100,000 file
 * rows in the measured mix's flat folders.
 */
export type PerfWorld = "tiles12" | "nav5k" | "nav100k";

export function isPerfWorld(search: string, world: PerfWorld): boolean {
  return new URLSearchParams(search).get("perf") === world;
}

/** The 12-tile world's workspaces: generic ones, each running one shell (`terminal-layout.ts`). */
export const PERF_TILES = Array.from({ length: 12 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  const cwd = `${TEAM_CONTENT_PATH}/perf/tile-${n}`;
  return { id: `generic:${cwd}`, cwd, name: `tile-${n}`, session: `perf-tile-${n}` };
});

/** Lines of scrollback each tile's shell holds, so the scroll case has history to move through. */
const TILE_SCROLLBACK_LINES = 2_400;
const tileOutput = new Map<string, string>();

/** A tile shell's canned output (built once per session), or undefined for any other session. */
export function perfTileOutput(session: string): string | undefined {
  const tile = PERF_TILES.find((each) => each.session === session);
  if (!tile) return undefined;
  let text = tileOutput.get(session);
  if (text === undefined) {
    const lines = Array.from(
      { length: TILE_SCROLLBACK_LINES },
      (_, i) => `${tile.name} line ${String(i + 1).padStart(4, "0")}: ok`,
    );
    text = `${lines.join("\r\n")}\r\n\x1b[32m~/${tile.name}\x1b[0m $ `;
    tileOutput.set(session, text);
  }
  return text;
}

/** The nav tree's shape: top folders, the folders inside each, and the files in each of those. */
const NAV_AREAS = 10;
const NAV_GROUPS = 5;
const NAV_FILES_PER_GROUP = 100;
export const NAV_5K_FILES = NAV_AREAS * NAV_GROUPS * NAV_FILES_PER_GROUP;

const pad = (n: number, width: number) => String(n).padStart(width, "0");

function folder(
  root: string,
  dirPath: string,
  subEpics: DerivedPipelineTree[],
  docs: string[],
  stories: StoryRef[] = [],
) {
  return {
    dirPath,
    dirName: dirPath.split("/").pop() ?? "",
    absoluteDirPath: dirPath ? `${root}/${dirPath}` : root,
    orderError: null,
    mainDoc: null,
    stories,
    docs: docs.map((fileName) => ({ fileName, filePath: `${root}/${dirPath}/${fileName}` })),
    subEpics,
  } satisfies DerivedPipelineTree;
}

/** The 5,000-file team content: `area-NN/group-N/file-NNNNN.md`, numbered in tree order. */
export function navTree5k(root: string): DerivedPipelineTree {
  let next = 0;
  const areas = Array.from({ length: NAV_AREAS }, (_, a) => {
    const area = `area-${pad(a + 1, 2)}`;
    const groups = Array.from({ length: NAV_GROUPS }, (_, g) => {
      const files = Array.from({ length: NAV_FILES_PER_GROUP }, () => `file-${pad(next++, 5)}.md`);
      return folder(root, `${area}/group-${g + 1}`, [], files);
    });
    return folder(root, area, groups, []);
  });
  return folder(root, "", areas, []);
}

/**
 * The 100,000-file tree's folders, as the scan scale harness's measured mix lays them out
 * (`perf_support/shaped_tree.rs`): three flat review folders of 42%, 32% and 9% of the files,
 * 4% stories in epics of 20, one wide docs folder of 1,000 and the rest in docs folders of 50.
 * The epics are plain folders here (no main doc), so every file is a row.
 */
export const NAV_100K_FILES = 100_000;
export const NAV_100K_REVIEWS = [
  ["findings", 42_000],
  ["notes", 9_000],
  ["rounds", 32_000],
] as const;
export const NAV_100K_STORIES = 4_000;
const NAV_100K_STORIES_PER_EPIC = 20;
export const NAV_100K_WIDE = ["area-big", 1_000] as const;
const NAV_100K_DOCS_PER_FOLDER = 50;
/** The folder first paint opens: the largest, so the nav paints its worst flat list. */
export const NAV_100K_OPEN = ["reviews", "reviews/findings"];

/**
 * The 100,000-file team content, every file `file-NNNNNN.md`, numbered in tree order:
 * `docs/area-big` and `docs/area-NNN`, then `reviews/<folder>`, then `stories/epic-NNN`.
 */
export function navTree100k(root: string): DerivedPipelineTree {
  let next = 0;
  const files = (count: number) => Array.from({ length: count }, () => `file-${pad(next++, 6)}.md`);
  const reviewFiles = NAV_100K_REVIEWS.reduce((sum, [, count]) => sum + count, 0);
  const rest = NAV_100K_FILES - reviewFiles - NAV_100K_STORIES - NAV_100K_WIDE[1];
  const docs = [folder(root, `docs/${NAV_100K_WIDE[0]}`, [], files(NAV_100K_WIDE[1]))];
  for (let i = 0; i * NAV_100K_DOCS_PER_FOLDER < rest; i++) {
    const count = Math.min(NAV_100K_DOCS_PER_FOLDER, rest - i * NAV_100K_DOCS_PER_FOLDER);
    docs.push(folder(root, `docs/area-${pad(i, 3)}`, [], files(count)));
  }
  const reviews = NAV_100K_REVIEWS.map(([name, count]) =>
    folder(root, `reviews/${name}`, [], files(count)),
  );
  const epics = Array.from({ length: NAV_100K_STORIES / NAV_100K_STORIES_PER_EPIC }, (_, e) => {
    const dir = `stories/epic-${pad(e, 3)}`;
    const stories = files(NAV_100K_STORIES_PER_EPIC).map(
      (fileName): StoryRef => ({
        team: null,
        fileName,
        filePath: `${root}/${dir}/${fileName}`,
        dependsOn: null,
        status: "backlog",
        documentType: "story",
        supportingDocs: null,
        storyId: fileName.replace(/\.md$/, ""),
        sourceRepo: null,
      }),
    );
    return folder(root, dir, [], [], stories);
  });
  return folder(
    root,
    "",
    [
      folder(root, "docs", docs, []),
      folder(root, "reviews", reviews, []),
      folder(root, "stories", epics, []),
    ],
    [],
  );
}

/** The spec's clock, when it is installed (`window.__perf`). */
type PerfClock = { start: { ms: number; endState: string } | null };

/** Each nav world's tree and the folders its first paint opens, relative to the team content. */
const NAV_WORLDS = {
  nav5k: { tree: navTree5k, open: ["area-01", "area-01/group-1"] },
  nav100k: { tree: navTree100k, open: NAV_100K_OPEN },
} satisfies Record<string, { tree: (root: string) => DerivedPipelineTree; open: string[] }>;
export type NavWorld = keyof typeof NAV_WORLDS;

/**
 * `?perf=nav5k` and `?perf=nav100k`: the team's scan answers the world's tree. Its first answer
 * stamps the spec's start clock, which the nav's first paint is timed from; a later rescan leaves
 * it. The app state is `base`'s (the demo's) with the folders the world's first paint needs open,
 * so the nav's first paint draws file rows.
 */
export function navPerfHandlers(base: HandlerRegistry, world: NavWorld = "nav5k"): HandlerRegistry {
  const { tree: build, open } = NAV_WORLDS[world];
  const loadBase = base.load_app_state;
  let stamped = false;
  return {
    // Synchronous, as the demo's is: some readers parse the answer without awaiting it.
    load_app_state: (args) => {
      const state = JSON.parse(String(loadBase(args))) as { viewer: object };
      state.viewer = {
        ...state.viewer,
        statusNavExpandedPaths: {
          [`${MOCK_ORG_SLUG}:${MOCK_TEAM_NAME}`]: open.map((dir) => `${TEAM_CONTENT_PATH}/${dir}`),
        },
      };
      return JSON.stringify(state);
    },
    scan_pipeline_tree: (args) => {
      const tree = build(String(args.teamContentPath).replace(/\/+$/, ""));
      const clock = (globalThis as { __perf?: PerfClock }).__perf;
      if (clock && !stamped) {
        stamped = true;
        clock.start = { ms: performance.now(), endState: "scan_pipeline_tree" };
      }
      return tree;
    },
  };
}
