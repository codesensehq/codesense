// SPDX-License-Identifier: MIT
/**
 * A file tile's tab moving to another window, through the real tile host, stores, frame registry
 * and hand-off: the move flushes the frames the file's tile hosts before it lets the tab go (each
 * doc body names its file as the viewer element, `[data-viewer-path]`, as a viewer tab does), and
 * the tile that takes the moved tile's space keeps its body: same frame element, no remount. Only
 * the viewers are stand-ins: the HTML one an iframe that registers as a centre frame as the real
 * one does, the markdown one an element naming its file.
 */
import { act, render } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  acknowledgeFlush,
  registerFrame,
  type LiveFrame,
} from "@/features/dashboard/lib/frame-lifecycle";
import { frameOf } from "@/features/dashboard/lib/frame-of";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  closedOf: () => [],
  whenPlaced: () => undefined,
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

/** Each stand-in viewer's frame, by file, with the flushes it was asked for. */
const viewers = vi.hoisted(() => ({
  mounts: [] as string[],
  flushes: [] as string[],
}));
vi.mock("@/features/dashboard/components/html-viewer", async () => {
  const { useEffect, useRef } = await import("react");
  return {
    HtmlViewer: ({ filePath }: { filePath: string }) => {
      const ref = useRef<HTMLIFrameElement>(null);
      useEffect(() => {
        viewers.mounts.push(filePath);
        const frame: LiveFrame = {
          frameId: `frame ${filePath}`,
          dashboard: filePath,
          documentPath: filePath,
          slotId: "centre",
          teamKey: TEAM,
          element: ref.current ?? undefined,
          hide: () => {},
          post: (message) => {
            if (message.type !== "codesense:flush") return;
            viewers.flushes.push(filePath);
            acknowledgeFlush(frame.frameId, message.id);
          },
        };
        return registerFrame(frame);
      }, [filePath]);
      return <iframe ref={ref} title={filePath} />;
    },
  };
});

vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  // A markdown page hosts frames for what it embeds: one stands in for them.
  StoryAwareMarkdown: ({ filePath }: { filePath: string }) => (
    <article>
      <iframe title={filePath} />
    </article>
  ),
}));

import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { createHandOff, mainTabSide } from "@/shared/windows/hand-off";
import { itemKeyOfTileTab } from "@/shared/windows/tile-tab-item";
import type { HandOffAck } from "@/shared/windows/window-slice";

import { TileHostMount } from "./tile-host-mount";

const TEAM = "acme:alpha";
const ROOT = "/orgs/acme/alpha/content";
const BOARD = "doc:acme:alpha/board.html";
const PLAN = "doc:acme:alpha/plan.html";
const NOTES = "doc:acme:alpha/notes.md";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [leaf(BOARD), leaf(PLAN)],
  sizes: [50, 50],
};

/** Whether a centre frame whose element is `element` is the frame of `path` to a move. */
const isFrameOf = (element: Element, path: string) =>
  frameOf(
    {
      frameId: "x",
      dashboard: "",
      slotId: "centre",
      teamKey: TEAM,
      element: element as HTMLIFrameElement,
      hide() {},
      post() {},
    },
    TEAM,
    path,
  );

async function settle() {
  await act(async () => {
    for (let n = 0; n < 5; n++) await Promise.resolve();
  });
}

beforeEach(async () => {
  viewers.mounts = [];
  viewers.flushes = [];
  resetTileKeysForTests();
  await readTileKeysFlag();
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }] as never,
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
  });
  useViewerStore.setState({
    workspaces: { [TEAM]: [] },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } },
    foregroundLayoutByRail: {},
  } as never);
  useTileCellTabs.setState({ byTeam: {} });
});
afterEach(() => {
  useTileCellTabs.setState({ byTeam: {} });
});

describe("a file tile's tab moving to another window", () => {
  it("flushes its tile's frame first, then lets it go; the tile beside keeps its frame", async () => {
    const view = render(<TileHostMount teamKey={TEAM} />);
    await settle();
    const board = view.getByTitle(`${ROOT}/board.html`);
    expect(viewers.mounts.sort()).toEqual([`${ROOT}/board.html`, `${ROOT}/plan.html`]);

    const key = itemKeyOfTileTab(TEAM, PLAN)!;
    expect(key).toEqual({ kind: "tab", team: TEAM, id: `${ROOT}/plan.html` });
    // The move finds the frame by its file, as it finds a viewer tab's.
    const plan = view.getByTitle(key.id) as HTMLIFrameElement;
    expect(isFrameOf(plan, key.id)).toBe(true);

    const acks: HandOffAck[] = [];
    const handOff = createHandOff(mainTabSide(), async (reply) => {
      acks.push(reply);
      return "committed";
    });
    await act(() => handOff.onHandOff({ key, moveId: "m1", budgetMs: 200, origin: "push" }));
    await settle();

    expect(viewers.flushes).toEqual([key.id]);
    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
    expect(leafWorkspaceIds(selectForegroundTileRoot(useViewerStore.getState(), TEAM))).toEqual([
      BOARD,
    ]);
    // The board took the space with no remount: the same frame element, mounted once.
    expect(view.getByTitle(`${ROOT}/board.html`)).toBe(board);
    expect(viewers.mounts.filter((path) => path.endsWith("board.html"))).toHaveLength(1);
  });

  it("finds a markdown tile's frames by its file, as an HTML tile's", async () => {
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: {
            kind: "split",
            axis: "row",
            children: [leaf(BOARD), leaf(NOTES)],
            sizes: [50, 50],
          },
        },
      },
    } as never);
    const view = render(<TileHostMount teamKey={TEAM} />);
    await settle();
    const key = itemKeyOfTileTab(TEAM, NOTES)!;
    const notes = view.getByTitle(key.id);
    expect(notes.closest("[data-viewer-path]")?.getAttribute("data-viewer-path")).toBe(key.id);
    expect(isFrameOf(notes, key.id)).toBe(true);
    expect(isFrameOf(view.getByTitle(`${ROOT}/board.html`), key.id)).toBe(false);
  });
});
