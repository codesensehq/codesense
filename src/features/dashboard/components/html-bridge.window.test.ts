// SPDX-License-Identifier: MIT
/**
 * A page's `openFile` lands where the shared viewer table says (`viewer-target.ts`): in a shell
 * window it opens in that window, in its tiles when the team shows there, with no
 * `window_open_in_main` call; from a one-item satellite it still goes to `main`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  resolve: vi.fn(),
  open: vi.fn(),
  tiles: vi.fn(() => false),
  inMain: vi.fn(async () => undefined),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  bridgeResolveOpenTarget: calls.resolve,
  windowOpenInMain: calls.inMain,
  windowTeamContentRoot: vi.fn(async () => "/home/me/work/acme/docs/content"),
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: calls.tiles,
}));
vi.mock("@/shared/lib/team-key", async (original) => ({
  ...(await original<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => "acme:docs",
}));
vi.mock("@/shared/lib/current-window", async (original) => ({
  ...(await original<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => false,
}));

import { resetMoveCommandsForTests } from "@/shared/windows/move-commands";
import { installSliceSource } from "@/shared/windows/slice";

import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";

const ROOT = "/home/me/work/acme/docs/content";
const PLAN = { path: `${ROOT}/plans/a.html`, org: "acme", team: "docs" };

let uninstall = () => {};
function inWindow(shell: boolean, layoutRef: string | null) {
  const slice = { label: "pane-3", layoutRef, items: [], shell };
  uninstall = installSliceSource({ current: () => slice, subscribe: () => () => {} });
}

beforeEach(() => {
  calls.resolve.mockImplementation(async () => PLAN);
});
afterEach(() => {
  uninstall();
  vi.clearAllMocks();
  resetMoveCommandsForTests();
});

describe("from a shell window", () => {
  it.each([
    ["showing a group", "acme:fg-morning"],
    ["that shows nothing", null],
  ])("%s, a file of the team on screen opens in its tiles here", async (_, shows) => {
    inWindow(true, shows);
    calls.tiles.mockReturnValueOnce(true);
    const result = await bridge.openFile(
      { path: "plans/a.html" },
      { docPath: `${ROOT}/index.html` },
    );
    expect(calls.tiles).toHaveBeenCalledExactlyOnceWith("acme:docs", PLAN.path, undefined, {
      preview: true,
      focus: false,
    });
    expect(calls.inMain).not.toHaveBeenCalled();
    expect(result).toEqual(PLAN);
  });

  it("a file with an anchor opens here by the default placement, not in main", async () => {
    inWindow(true, "acme:fg-morning");
    await bridge.openFile({ path: "plans/a.html#risks" }, { docPath: `${ROOT}/index.html` });
    expect(calls.open).toHaveBeenCalledOnce();
    expect(calls.inMain).not.toHaveBeenCalled();
  });
});

it("from a one-item satellite the open still goes to main", async () => {
  inWindow(false, null);
  await bridge.openFile({ path: "plans/a.html" }, { docPath: `${ROOT}/index.html` });
  expect(calls.inMain).toHaveBeenCalledExactlyOnceWith({ team: "acme:docs", path: "plans/a.html" });
  expect(calls.open).not.toHaveBeenCalled();
  expect(calls.tiles).not.toHaveBeenCalled();
});
