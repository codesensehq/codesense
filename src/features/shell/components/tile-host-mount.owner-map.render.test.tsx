// SPDX-License-Identifier: MIT
/**
 * A change of the keys another window holds runs only the orphan reconcile: the owner map's
 * update commits no tile body and remounts nothing, and writes neither store the strip and the
 * tile host draw from. The reconcile mounts beside the host, as the terminal section mounts it.
 * Each doc body sits in its own `Profiler`, as in the pressure test.
 */
import { act, fireEvent, render, screen } from "@/test-utils";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { workspaceKey } from "@/shared/lib/workspace-key";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { canonicalItemKey } from "@/shared/windows/item-key";
import { applyOwnerMap } from "@/shared/windows/owner-map";
import { registerPinEdge, resetPinEdgeForTests } from "@/features/viewer/lib/pin-edge-slot";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => Promise.resolve(true),
}));
// Another window shows the team, so a tile's Move to ▸ has a window row to offer.
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  windowMoveTargets: async () => [
    { label: "sat-1", number: 2, title: "Alpha", shows: "acme:alpha" },
  ],
}));

/** Each doc body's commits and mounts, by file. */
const docs = vi.hoisted(() => ({
  commits: {} as Record<string, number>,
  mounts: [] as string[],
}));
vi.mock("@/features/dashboard/components/html-viewer", async () => {
  const { useEffect } = await import("react");
  return {
    HtmlViewer: ({ filePath }: { filePath: string }) => {
      useEffect(() => void docs.mounts.push(filePath), [filePath]);
      return (
        <Profiler
          id={filePath}
          onRender={() => (docs.commits[filePath] = (docs.commits[filePath] ?? 0) + 1)}
        >
          <div data-doc={filePath} />
        </Profiler>
      );
    },
  };
});
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);
/** Counts the reconciles the owner map's change runs. */
const reconciles = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/features/viewer/lib/tile-terminals", async (original) => {
  const actual = await original<typeof import("@/features/viewer/lib/tile-terminals")>();
  return {
    ...actual,
    reconcileTiledTerminals: (...args: Parameters<typeof actual.reconcileTiledTerminals>) => {
      reconciles.count += 1;
      actual.reconcileTiledTerminals(...args);
    },
  };
});

import { TiledTerminalReconcile, TileHostMount } from "./tile-host-mount";

const KEYS = ["doc:acme:alpha/d0.html", "doc:acme:alpha/d1.html"];
const FILES = ["/orgs/acme/alpha/content/d0.html", "/orgs/acme/alpha/content/d1.html"];
const tree: MosaicNode = {
  kind: "split",
  axis: "row",
  children: KEYS.map((id) => ({ kind: "leaf", id })),
  sizes: [50, 50],
};

beforeEach(() => {
  docs.commits = {};
  docs.mounts = [];
  reconciles.count = 0;
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }],
  } as never);
  useViewerStore.setState({ foregroundLayout: { "acme:alpha": { root: tree } } } as never);
  applyOwnerMap({});
});

async function settle() {
  await act(async () => {
    for (let n = 0; n < 5; n++) await Promise.resolve();
  });
}

describe("an owner-map change with a satellite's terminal key", () => {
  it("reruns the reconcile, commits no tile body, keeps every node and writes no store", async () => {
    const { container } = render(
      <>
        <TiledTerminalReconcile />
        <TileHostMount teamKey="acme:alpha" />
      </>,
    );
    await settle();
    const nodes = [...container.querySelectorAll<HTMLElement>("[data-doc]")];
    expect(nodes.map((n) => n.dataset.doc)).toEqual(FILES);
    const mounts = [...docs.mounts];
    docs.commits = {};
    const before = reconciles.count;
    let writes = 0;
    const offViewer = useViewerStore.subscribe(() => void (writes += 1));
    const offCells = useTileCellTabs.subscribe(() => void (writes += 1));

    act(() =>
      applyOwnerMap({
        [canonicalItemKey({ kind: "tile", team: "acme:alpha", id: "tab-7" })]: "sat-1",
      }),
    );
    await settle();
    offViewer();
    offCells();

    expect(reconciles.count).toBe(before + 1);
    expect(FILES.map((f) => docs.commits[f] ?? 0)).toEqual([0, 0]);
    expect(docs.mounts).toEqual(mounts);
    const after = [...container.querySelectorAll<HTMLElement>("[data-doc]")];
    expect(after).toHaveLength(nodes.length);
    after.forEach((node, i) => expect(node).toBe(nodes[i]));
    expect(writes).toBe(0);
  });
});

describe("a host given a workspace's own tree", () => {
  const W = { id: "w1", kind: "generic" as const, cwd: "/w1", status: "ready" as const };
  const KEY = workspaceKey("acme:alpha", W);
  const [, DOC] = KEYS;

  beforeEach(() => {
    useViewerStore.setState({
      workspaces: { "acme:alpha": [W] },
      foregroundLayout: { "acme:alpha": { root: { kind: "leaf", id: "w1" } } },
      workspaceTileLayout: { [KEY]: tree },
      boundWorkspaceKeys: [KEY],
    } as never);
    useTileCellTabs.setState({ byTeam: {} });
  });

  /** The rows of the menu open now, and of its Move to ▸. */
  async function menuRows(): Promise<string[]> {
    const rows = (await screen.findAllByRole("menuitem")).map((r) => r.textContent ?? "");
    const moveTo = screen.queryByRole("menuitem", { name: "Move to" });
    if (moveTo) {
      act(() => {
        moveTo.focus();
        fireEvent.keyDown(moveTo, { key: "ArrowRight" });
      });
      await settle();
    }
    const all = screen.getAllByRole("menuitem").map((r) => r.textContent ?? "");
    act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle();
    return [...new Set([...rows, ...all])];
  }
  const UNWIRED = /New tab|Pinned edge|Move to New Window|Window \d/;

  async function tileAndTabRows(container: HTMLElement): Promise<string[]> {
    const more = screen.getAllByRole("button", { name: /^More for / })[0]!;
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    const tile = await menuRows();
    const tab = container.querySelector<HTMLElement>("[role=tab]")!;
    act(() => void fireEvent.contextMenu(tab));
    const own = await menuRows();
    return [...tile, ...own];
  }

  it("its tile and tab menus draw no row it can't do yet, its + draws, and Close tile closes in its tree", async () => {
    const off = registerPinEdge({
      row: () => ({ explanation: "Pin it", hint: null, full: false }),
      pin: async () => "pinned",
    });
    try {
      // `tile-move-menu.test.tsx` pins these rows drawn for a team's own tile.
      const foreground = useViewerStore.getState().foregroundLayout;
      const { container } = render(
        <TileHostMount scope={KEY} landmark="area:probe" role="region" />,
      );
      await settle();
      const rows = await tileAndTabRows(container);
      expect(rows.filter((r) => UNWIRED.test(r))).toEqual([]);
      // Its + draws: it offers only what opens in its own tree (`tile-new-tab-menu.test.tsx`).
      expect(container.querySelector("[aria-label='New tab']")).not.toBeNull();

      const more = screen.getAllByRole("button", { name: /^More for / })[0]!;
      fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
      const close = await screen.findByRole("menuitem", { name: /Close tile/ });
      act(() => void fireEvent.click(close));
      await vi.waitFor(() =>
        expect(
          leafWorkspaceIds(useViewerStore.getState().workspaceTileLayout[KEY] ?? null),
        ).toEqual([KEYS[1]]),
      );
      expect(useViewerStore.getState().foregroundLayout).toBe(foreground);
    } finally {
      off();
      resetPinEdgeForTests();
    }
  });

  it("draws both its tiles, focuses the one pressed and closes a tile with its last tab", async () => {
    const { container } = render(<TileHostMount scope={KEY} landmark="area:probe" role="region" />);
    await settle();
    expect(
      [...container.querySelectorAll<HTMLElement>("[data-doc]")].map((n) => n.dataset.doc),
    ).toEqual(FILES);

    const doc = container.querySelector<HTMLElement>(`[data-doc="${FILES[1]}"]`)!;
    // A press focuses what it lands in; jsdom moves no focus on a press, so the test does.
    act(() => {
      fireEvent.pointerDown(doc);
      fireEvent.focusIn(doc);
    });
    expect(focusOfTeam(useTileFocus.getState().byTeam, KEY).focused).toBe(DOC);

    // A tile with one tab closes with its group header's ×: the tab draws no second close.
    const closes = screen.getAllByRole("button", { name: "Close tile group" });
    act(() => void fireEvent.click(closes[1]!));
    await settle();
    await vi.waitFor(() =>
      expect(leafWorkspaceIds(useViewerStore.getState().workspaceTileLayout[KEY] ?? null)).toEqual([
        KEYS[0],
      ]),
    );
  });
});
