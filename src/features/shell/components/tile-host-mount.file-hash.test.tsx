// SPDX-License-Identifier: MIT
/**
 * An anchor an open asks for (`requestFileHash`) reaches the viewer of the tile showing that file,
 * in the tiles of the team on screen, and is dropped once the viewer scrolled to it. A tile
 * showing another file is not asked.
 */
import { act, render } from "@/test-utils";
import { beforeEach, expect, it, vi } from "vitest";

import { fileTileKeyOf } from "@/features/viewer/lib/tile-key-actions";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));

/** Each markdown viewer's latest props, by file. */
const viewers = vi.hoisted(() => ({
  props: {} as Record<string, { pendingHash?: string | null; onPendingHashConsumed?: () => void }>,
}));
vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  StoryAwareMarkdown: (p: {
    filePath: string;
    pendingHash?: string | null;
    onPendingHashConsumed?: () => void;
  }) => {
    viewers.props[p.filePath] = p;
    return <div data-markdown={p.filePath} />;
  },
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { TileHostMount } from "./tile-host-mount";

const TEAM = "acme:alpha";
const PLAN = "/orgs/acme/alpha/content/plan.md";
const NOTES = "/orgs/acme/alpha/content/notes.md";

beforeEach(() => {
  viewers.props = {};
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }] as never,
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
  });
  const leaf = (path: string): MosaicNode => ({ kind: "leaf", id: fileTileKeyOf(TEAM, path)! });
  const root: MosaicNode = {
    kind: "split",
    axis: "row",
    children: [leaf(PLAN), leaf(NOTES)],
    sizes: [50, 50],
  };
  useViewerStore.setState({
    foregroundLayout: { [TEAM]: { root } },
    fileHashRequests: {},
  } as never);
});

it("hands an asked-for anchor to its file's tile alone, and drops it once scrolled to", async () => {
  render(<TileHostMount teamKey={TEAM} />);
  await act(async () => {});
  expect(viewers.props[PLAN]?.pendingHash).toBeNull();

  act(() => useViewerStore.getState().requestFileHash(TEAM, PLAN, "#goals"));
  expect(viewers.props[PLAN]?.pendingHash).toBe("#goals");
  expect(viewers.props[NOTES]?.pendingHash).toBeNull();

  act(() => viewers.props[PLAN]!.onPendingHashConsumed!());
  expect(useViewerStore.getState().fileHashRequests[TEAM]).toBeUndefined();
  expect(viewers.props[PLAN]?.pendingHash).toBeNull();
});
