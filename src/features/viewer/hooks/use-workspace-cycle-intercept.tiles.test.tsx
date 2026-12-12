// SPDX-License-Identifier: MIT
/**
 * ⌥⌘+arrow from a terminal tile, end to end: the capture-phase intercept, the real registry
 * action and the real tile keys over the real stores. Two tile groups sit side by side, the left
 * one showing a terminal tab with keyboard focus in it; the arrow moves focus to the group beside,
 * beside a workspace and with tile groups alone, no workspace in the team's list (the shells' home
 * is a workspace only their host holds, as a team whose only workspace is its Foreman's).
 * Only the layout write, the flag read and the native commands are faked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
} from "@/test/terminal-layout-harness";
import { keydown } from "@/test/keydown";
import { restorePlatform, setPlatform } from "@/test/platform";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

const backend = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => backend.tiles),
  windowFocusOwner: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  closedOf: () => [],
  whenPlaced: () => undefined,
}));

import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { readTileKeysFlag, resetTileKeysForTests } from "../lib/tile-key-actions";
import { feedTileFocus } from "../lib/tile-focus-feed";
import { useWorkspaceCycleIntercept } from "./use-workspace-cycle-intercept";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const SHELL = "term-1";
/** The workspace the team's shells run in, as a host holds it: not in the team's list. */
const HOME = "ws:foreman--home";
const PLAN = "doc:acme:default/plan.md";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });

/** A terminal's group and a file's group beside it, after a workspace or alone. */
const treeOf = (withWorkspace: boolean): MosaicNode => ({
  kind: "split",
  axis: "row",
  sizes: withWorkspace ? [40, 30, 30] : [50, 50],
  children: [...(withWorkspace ? [leaf("w1")] : []), leaf(SHELL), leaf(PLAN)],
});

/** Draws the bodies as the workbench's body layer does, marked with main's area: each group's
 *  frame and tab, the terminal's body holding its session's xterm. Returns the terminal's input. */
function draw(): HTMLTextAreaElement {
  document.body.replaceChildren();
  document.body.setAttribute("data-tile-host-mount", "");
  const layer = document.body.appendChild(document.createElement("section"));
  layer.dataset.tileBodyLayer = "";
  layer.dataset.tileArea = "main";
  let input: HTMLTextAreaElement | null = null;
  for (const key of [SHELL, PLAN]) {
    const body = layer.appendChild(document.createElement("div"));
    body.dataset.tileBody = key;
    body.dataset.tileShown = "true";
    const frame = body.appendChild(document.createElement("div"));
    frame.dataset.tileFrame = key;
    const tab = frame.appendChild(document.createElement("button"));
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "true");
    if (key === SHELL) {
      const session = frame.appendChild(document.createElement("div"));
      session.setAttribute("data-terminal-session-id", "s1");
      const xterm = session.appendChild(document.createElement("div"));
      xterm.className = "xterm";
      input = xterm.appendChild(document.createElement("textarea"));
    }
  }
  return input!;
}

async function frames() {
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
}

let stopFeed: () => void = () => {};
async function seed(withWorkspace: boolean) {
  setPlatform("MacIntel");
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  useViewerStore.setState({
    workspaces: { [TEAM]: withWorkspace ? [ws("w1")] : [] },
    activeWorkspace: { [TEAM]: withWorkspace ? "w1" : HOME },
    foregroundLayout: { [TEAM]: { preset: "custom", root: treeOf(withWorkspace) } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  // The shells' home: a workspace the host runs them in, as tiles, which the team's list doesn't
  // name.
  if (!withWorkspace)
    seedTerminalTabs(TEAM, HOME, [
      { session: SHELL, placement: "background", tags: { tile: HOME } },
    ]);
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
  stopFeed = feedTileFocus(TEAM);
}

afterEach(() => {
  cleanup();
  stopFeed();
  document.body.removeAttribute("data-tile-host-mount");
  document.body.replaceChildren();
  restorePlatform();
});

describe.each([
  ["beside a workspace", true],
  ["with tile groups alone, no workspace listed", false],
])("⌥⌘+arrow in a terminal tile, %s", (_, withWorkspace) => {
  it("moves focus to the tile group beside, and the shell never sees the arrow", async () => {
    await seed(withWorkspace);
    renderHook(() => useWorkspaceCycleIntercept(""));
    const input = draw();
    input.focus();
    expect(focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused).toBe(SHELL);

    const event = keydown({ key: "ArrowRight", code: "ArrowRight", metaKey: true, altKey: true });
    input.dispatchEvent(event);
    await frames();

    expect(event.defaultPrevented).toBe(true);
    expect(focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused).toBe(PLAN);
    expect(
      document.activeElement?.closest("[data-tile-frame]")?.getAttribute("data-tile-frame"),
    ).toBe(PLAN);
  });
});
