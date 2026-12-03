// SPDX-License-Identifier: MIT
/**
 * Who owns the layout control: with tiles on and two tiles or more, Arrange ▾ replaces the old
 * button; while the active workspace's terminals show as a grid, its picker stays; with tiles off,
 * or one tile, the old button stays. `tilesArrangeLayout` is the rule, and ⌘⇧L reads it too.
 */
import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders as render } from "../../../../tests/support/helpers/render-with-providers";

vi.mock("@/tauri/commands", () => ({
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  saveAppState: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { tilesArrangeLayout, useViewerStore } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";

import { CliBottomChrome } from "./cli-bottom-chrome";

installTerminalLayoutHarness();

const TEAM = "solo:default";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TWO: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [70, 30],
  children: [leaf("ws-a"), leaf("ws-b")],
};

function seed({ tiles, root = TWO }: { tiles: boolean; root?: MosaicNode }) {
  act(() => {
    useOrgStore.setState({ activeOrgSlug: "solo", activeTeamName: "default", stateLoaded: true });
    useViewerStore.getState().applyLayout({ kind: "tiles", on: tiles });
    useViewerStore.setState({
      openedTeams: [TEAM],
      workspaces: {
        [TEAM]: [
          { id: "ws-a", kind: "story", cwd: "/a", status: "ready" },
          { id: "ws-b", kind: "story", cwd: "/b", status: "ready" },
        ],
      },
      activeWorkspace: { [TEAM]: "ws-a" },
      foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
      foregroundLayoutByRail: {},
      terminalVisible: true,
      layoutMode: "shared",
    });
  });
}

/** The active workspace's two terminals, shown as a grid. */
const gridShows = () =>
  act(() => void seedTerminalTabs(TEAM, "ws-a", ["t1", "t2"], { paned: ["t1", "t2"] }));

const rule = () => tilesArrangeLayout(useViewerStore.getState(), TEAM);
const arrange = () => screen.queryByTestId("tile-arrange");
const oldButton = () => screen.queryByTestId("cli-chrome-layout");

beforeEach(() => {
  act(() => useViewerStore.setState({ foregroundLayout: {}, workspaces: {}, activeWorkspace: {} }));
});

describe("tilesArrangeLayout", () => {
  it("holds with tiles on, two tiles and no grid showing", () => {
    seed({ tiles: true });
    expect(rule()).toBe(true);
  });

  it("does not while the active workspace's terminals show as a grid", () => {
    seed({ tiles: true });
    gridShows();
    expect(rule()).toBe(false);
  });

  it("does not with tiles off, or with one tile", () => {
    seed({ tiles: false });
    expect(rule()).toBe(false);
    seed({ tiles: true, root: leaf("ws-a") });
    expect(rule()).toBe(false);
  });

  it("holds when a workspace has several terminals but no grid shows", () => {
    seed({ tiles: true });
    act(() => void seedTerminalTabs(TEAM, "ws-a", ["t1", "t2"]));
    expect(rule()).toBe(true);
  });
});

describe("the layout control", () => {
  it("with tiles on, Arrange ▾ replaces the old button, a workspace's terminals in tabs or not", () => {
    seed({ tiles: true });
    act(() => void seedTerminalTabs(TEAM, "ws-a", ["t1", "t2"]));
    render(<CliBottomChrome />);
    expect(arrange()).toBeInTheDocument();
    expect(oldButton()).not.toBeInTheDocument();
  });

  it("while the tab grid shows, the old picker stays and arranges the tabs", () => {
    seed({ tiles: true });
    gridShows();
    render(<CliBottomChrome />);
    expect(arrange()).not.toBeInTheDocument();
    expect(oldButton()).toHaveAttribute("data-target", "tabs");
  });

  it("with tiles off, the old button stays", () => {
    seed({ tiles: false });
    render(<CliBottomChrome />);
    expect(arrange()).not.toBeInTheDocument();
    expect(oldButton()).toHaveAttribute("data-target", "workspaces");
  });
});
