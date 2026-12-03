// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEAM_CONTENT_PATH } from "../fixtures";
import { createMockBackend } from "../mock-backend";
import { resolveScenario } from "../scenario";
import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";
import {
  isPerfWorld,
  NAV_100K_FILES,
  NAV_100K_OPEN,
  NAV_100K_PARTIAL_GAP_MS,
  NAV_100K_PARTIALS,
  NAV_5K_FILES,
  navTree100k,
  navTree100kPartial,
  navTree5k,
} from "./perf-worlds";

/** Every file row the nav would draw for `tree`, depth first, and the folders holding them. */
function walk(tree: DerivedPipelineTree, depth = 0, out = { files: [] as string[], depths: [0] }) {
  for (const doc of tree.docs ?? []) out.files.push(doc.filePath);
  for (const story of tree.stories) out.files.push(story.filePath);
  for (const sub of tree.subEpics) {
    out.depths.push(depth + 1);
    walk(sub, depth + 1, out);
  }
  return out;
}

describe("perf worlds", () => {
  it("reads ?perf=tiles12 and ?perf=nav5k and nothing else", () => {
    expect(isPerfWorld("?perf=tiles12", "tiles12")).toBe(true);
    expect(isPerfWorld("?perf=nav5k", "nav5k")).toBe(true);
    expect(isPerfWorld("?perf=nav5k", "tiles12")).toBe(false);
    expect(isPerfWorld("?perf=tiles", "tiles12")).toBe(false);
    expect(isPerfWorld("", "nav5k")).toBe(false);
    expect(isPerfWorld("?perf=nav100k", "nav100k")).toBe(true);
    expect(isPerfWorld("?perf=nav100k", "nav5k")).toBe(false);
  });

  it("the nav tree holds exactly 5,000 file rows, unique, in nested folders", () => {
    const { files, depths } = walk(navTree5k("/root"));
    expect(NAV_5K_FILES).toBe(5_000);
    expect(files).toHaveLength(5_000);
    expect(new Set(files).size).toBe(5_000);
    expect(Math.max(...depths)).toBeGreaterThanOrEqual(2);
    expect(files.every((file) => file.startsWith("/root/"))).toBe(true);
    // The first and the last generated rows are the ones the spec looks for.
    expect(files[0]).toMatch(/\/file-00000\.md$/);
    expect(files.at(-1)).toMatch(/\/file-04999\.md$/);
  });
});

describe("the 12-tile world with tiles on", () => {
  it("reads the tiles flag on only with ?tiles=on, and the renderer under no memory pressure", async () => {
    const host = createMockBackend(resolveScenario(""), "?perf=tiles12&tiles=on");
    expect(await host("tiles_enabled")).toBe(true);
    expect(await host("renderer_memory_pressure_state")).toBe(false);
    const plain = createMockBackend(resolveScenario(""), "?perf=tiles12");
    expect(await plain("tiles_enabled")).toBe(false);
  });
});

describe("the 100,000-file nav tree", () => {
  const tree = navTree100k("/root");
  /** The file rows directly in each folder, by its path under the root. */
  const perFolder = new Map<string, number>();
  (function visit(node: DerivedPipelineTree) {
    const rows = (node.docs ?? []).length + node.stories.length;
    if (rows) perFolder.set(node.dirPath, rows);
    node.subEpics.forEach(visit);
  })(tree);
  const under = (prefix: string) =>
    [...perFolder].filter(([dir]) => dir.startsWith(prefix)).map(([, rows]) => rows);
  const sum = (rows: number[]) => rows.reduce((a, b) => a + b, 0);

  it("holds exactly 100,000 file rows, unique, numbered in tree order", () => {
    const { files } = walk(tree);
    expect(NAV_100K_FILES).toBe(100_000);
    expect(files).toHaveLength(100_000);
    expect(new Set(files).size).toBe(100_000);
    expect(files[0]).toBe("/root/docs/area-big/file-000000.md");
    expect(files.at(-1)).toBe("/root/stories/epic-199/file-099999.md");
  });

  it("splits its files as the measured mix does", () => {
    expect(perFolder.get("reviews/findings")).toBe(42_000);
    expect(perFolder.get("reviews/rounds")).toBe(32_000);
    expect(perFolder.get("reviews/notes")).toBe(9_000);
    expect(perFolder.get("docs/area-big")).toBe(1_000);
    const epics = under("stories/");
    expect(epics).toHaveLength(200);
    expect(epics.every((rows) => rows === 20)).toBe(true);
    const stories = tree.subEpics.find((node) => node.dirPath === "stories")!;
    expect(stories.subEpics.every((epic) => epic.stories.length === 20 && !epic.docs?.length)).toBe(
      true,
    );
    const areas = under("docs/area-").slice(1);
    expect(areas).toHaveLength(240);
    expect(areas.every((rows) => rows === 50)).toBe(true);
    expect(sum(areas)).toBe(12_000);
  });

  it("opens the largest folder for first paint", () => {
    expect(NAV_100K_OPEN).toEqual(["reviews", "reviews/findings"]);
    expect(Math.max(...perFolder.values())).toBe(perFolder.get("reviews/findings"));
  });
});

describe("the ?perf=nav5k backend", () => {
  const perf = globalThis as { __perf?: { start: unknown } };
  afterEach(() => delete perf.__perf);

  const scanner = (search: string) => {
    const router = createMockBackend(resolveScenario(search), search);
    return () =>
      router("scan_pipeline_tree", {
        teamContentPath: `${TEAM_CONTENT_PATH}/`,
      }) as Promise<DerivedPipelineTree>;
  };

  it("answers scan_pipeline_tree with the 5,000-file tree and stamps the start once", async () => {
    perf.__perf = { start: null };
    const scan = scanner("?perf=nav5k");
    const tree = await scan();
    expect(walk(tree).files).toHaveLength(5_000);
    expect(tree.absoluteDirPath).toBe(TEAM_CONTENT_PATH);
    const start = perf.__perf.start as { ms: number; endState: string };
    expect(start.endState).toBe("scan_pipeline_tree");
    expect(typeof start.ms).toBe("number");
    // A rescan (a file watcher's refresh) doesn't move the start the first paint is timed from.
    perf.__perf.start = null;
    await scan();
    expect(perf.__perf.start).toBeNull();
  });

  it("boots with the first area and its first group open, so a file row paints first", async () => {
    const search = "?perf=nav5k";
    const state = JSON.parse(
      String(await createMockBackend(resolveScenario(search), search)("load_app_state")),
    ) as { viewer: { statusNavExpandedPaths: Record<string, string[]> } };
    expect(Object.values(state.viewer.statusNavExpandedPaths)).toEqual([
      [`${TEAM_CONTENT_PATH}/area-01`, `${TEAM_CONTENT_PATH}/area-01/group-1`],
    ]);
  });

  it("answers ?perf=nav100k with the 100,000-file tree, its largest folder open", async () => {
    perf.__perf = { start: null };
    const search = "?perf=nav100k";
    expect(walk(await scanner(search)()).files).toHaveLength(100_000);
    expect((perf.__perf.start as { endState: string }).endState).toBe("scan_pipeline_tree");
    const state = JSON.parse(
      String(await createMockBackend(resolveScenario(search), search)("load_app_state")),
    ) as { viewer: { statusNavExpandedPaths: Record<string, string[]> } };
    expect(Object.values(state.viewer.statusNavExpandedPaths)).toEqual([
      [`${TEAM_CONTENT_PATH}/reviews`, `${TEAM_CONTENT_PATH}/reviews/findings`],
    ]);
  });

  it("streams ?perf=nav100kStream's partials down the scan's channel, then answers the whole tree", async () => {
    perf.__perf = { start: null };
    const runCallback = vi.fn();
    vi.stubGlobal("__TAURI_INTERNALS__", { runCallback });
    vi.useFakeTimers();
    const search = "?perf=nav100kStream";
    const router = createMockBackend(resolveScenario(search), search);
    const scan = router("scan_pipeline_tree", {
      teamContentPath: TEAM_CONTENT_PATH,
      partial: { id: 7 },
    }) as Promise<DerivedPipelineTree>;
    // Each partial waits its gap, so one partial's paint is timed before the next arrives.
    expect(runCallback).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NAV_100K_PARTIAL_GAP_MS - 1);
    expect(runCallback).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NAV_100K_PARTIAL_GAP_MS * NAV_100K_PARTIALS);
    const tree = await scan;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect((perf.__perf as { partials?: { read: number }[] }).partials?.map((p) => p.read)).toEqual(
      [25_000, 50_000, 75_000],
    );
    expect(runCallback.mock.calls.map(([id, { index }]) => [id, index])).toEqual([
      [7, 0],
      [7, 1],
      [7, 2],
    ]);
    expect(tree.progress).toBeUndefined();
    expect(walk(tree).files).toHaveLength(100_000);
  });

  it("leaves the default world's scan alone", async () => {
    perf.__perf = { start: null };
    expect(walk(await scanner("")()).files.length).toBeLessThan(5_000);
    expect(perf.__perf.start).toBeNull();
  });
});

describe("the 100,000-file nav tree read in partials", () => {
  const pendingIn = (tree: DerivedPipelineTree): string[] => [
    ...(tree.docs ?? []).filter((doc) => doc.pending).map((doc) => doc.fileName),
    ...tree.subEpics.flatMap(pendingIn),
  ];

  it.each(Array.from({ length: NAV_100K_PARTIALS }, (_, i) => i))(
    "partial %i lists every file and leaves the unread ones pending, in tree order",
    (index) => {
      const partial = navTree100kPartial("/root", index);
      const read = (NAV_100K_FILES * (index + 1)) / (NAV_100K_PARTIALS + 1);
      expect(walk(partial).files).toHaveLength(NAV_100K_FILES);
      const pending = pendingIn(partial);
      expect(pending).toHaveLength(NAV_100K_FILES - read);
      expect(pending.every((name) => Number(name.slice(5, 11)) >= read)).toBe(true);
      expect(partial.progress).toEqual({
        filesSeen: NAV_100K_FILES,
        filesPending: NAV_100K_FILES - read,
        dirsPending: 0,
        stopped: false,
      });
    },
  );
});
