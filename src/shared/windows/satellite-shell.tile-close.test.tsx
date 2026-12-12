// SPDX-License-Identifier: MIT
/**
 * A satellite window that draws workspace tiles (the shell) mounts the empty-tile rule beside its
 * tile host: a tile the owner map gives this window closes once its last tab ends, its only tile
 * stays, and a tile the map leaves to `main` is `main`'s to close. The real `SatelliteShell` over
 * the real store and the test terminal host; the window's chrome and the tile host are markers.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { END_SETTLE_MS } from "@/features/viewer/hooks/use-empty-workspace-tile-close";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  selectForegroundTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { Org } from "@/shared/types/domain";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";

import { canonicalItemKey } from "./item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "./owner-map";
import { SatelliteShell } from "./satellite-shell";
import { resolveLayoutRef } from "./shell-layout";
import type { SliceView } from "./slice";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: vi.fn(async () => true) }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowFocus: vi.fn(async () => {}),
  windowShowMain: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));
// This bundle runs as the satellite `pane-x`.
vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  currentWindowLabel: () => "pane-x",
  isMainWindow: () => false,
  closeCurrentWindow: vi.fn(async () => {}),
}));
vi.mock("./shell-layout", () => ({ askHome: vi.fn(), resolveLayoutRef: vi.fn() }));
vi.mock("./window-list", () => ({ windowNumberOf: vi.fn(async () => 2) }));
vi.mock("./satellite-tab-item", () => ({ useSatelliteTitle: vi.fn() }));
vi.mock("./satellite-shortcuts", () => ({ satelliteGate: () => ({}) }));
vi.mock("@/features/viewer/hooks/use-workspace-cycle-intercept", () => ({
  useWorkspaceCycleIntercept: () => {},
}));
vi.mock("@/features/viewer/hooks/use-cli-repo-path", () => ({ useCliRepoPath: () => "/repo" }));
vi.mock("@/features/shell/components/window-bar", () => ({
  WindowBar: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/features/viewer/components/open-work-strip", () => ({ OpenWorkStrip: () => null }));
vi.mock("@/features/shell/components/tile-host-mount", async (actual) => ({
  ...(await actual<typeof import("@/features/shell/components/tile-host-mount")>()),
  TileHostMount: () => <div>tiles</div>,
}));

installTerminalLayoutHarness();

const TEAM = "acme:default";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (...children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  sizes: children.map(() => 100 / children.length),
  children,
});
const s = () => useViewerStore.getState();
const leaves = () => leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM));
const pastSettle = () => act(() => new Promise<void>((r) => setTimeout(r, END_SETTLE_MS + 50)));
const SLICE = {
  label: "pane-x",
  items: [],
  layoutRef: "acme:fg-1",
  number: 2,
  shell: true,
  repo: "acme",
} as unknown as SliceView;

/** This window's store showing `root` over workspaces `ids`, each with its `tabs`; the owner map
 *  gives this window the tiles `held`. */
async function showWindow(
  ids: string[],
  root: MosaicNode,
  tabs: Record<string, string[]>,
  held: string[],
) {
  useViewerStore.setState({
    workspaces: { [TEAM]: ids.map(ws) },
    activeWorkspace: { [TEAM]: ids[0] },
    softClosedWorkspaces: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
  for (const [id, sessions] of Object.entries(tabs)) seedTerminalTabs(TEAM, id, sessions);
  refetchTestLayout();
  applyOwnerMap(
    Object.fromEntries(
      held.map((id) => [canonicalItemKey({ kind: "tile", team: TEAM, id }), "pane-x"]),
    ),
  );
  render(<SatelliteShell slice={SLICE} />);
  expect(await screen.findByText("tiles")).toBeTruthy();
}

beforeEach(async () => {
  useOrgStore.setState({
    orgs: [{ slug: "acme", teams: [{ name: "default" }] } as unknown as Org],
    activeOrgSlug: "acme",
    activeTeamName: "default",
  });
  vi.mocked(resolveLayoutRef).mockResolvedValue({
    target: { kind: "foreground", teamKey: TEAM, railKey: null },
    name: "Home",
  } as never);
  resetLayoutUndoForTests();
  resetOwnerMapForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
afterEach(() => {
  cleanup();
  resetTileKeysForTests();
  vi.clearAllMocks();
});

describe("a satellite window's workspace tiles", () => {
  it("close in the window the owner map gives them, once their last tab ends", async () => {
    await showWindow(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] }, [
      "w1",
      "w2",
    ]);
    await act(() => void terminalHost().closeTab("a", "kill"));
    await pastSettle();
    expect(leaves()).toEqual(["w2"]);
    expect(s().workspaces[TEAM]?.map((w) => w.id)).toEqual(["w1", "w2"]);
  });

  it("keep the window's only tile on its empty body", async () => {
    await showWindow(["w1"], leaf("w1"), { w1: ["a"] }, ["w1"]);
    await act(() => void terminalHost().closeTab("a", "kill"));
    await pastSettle();
    expect(leaves()).toEqual(["w1"]);
  });

  it("leave a tile the owner map gives main to main", async () => {
    await showWindow(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] }, ["w2"]);
    await act(() => void terminalHost().closeTab("a", "kill"));
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
  });
});
