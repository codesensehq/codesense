// SPDX-License-Identifier: MIT
/**
 * A page's `openFile` in a satellite: the window holds one item, so the open goes to `main`
 * (`window_open_in_main`) relative to the target team's root, with its new-tab and hash
 * options, and never opens in this window's own viewer.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  resolve: vi.fn(),
  open: vi.fn(),
  inMain: vi.fn(async () => undefined),
  main: false,
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  bridgeResolveOpenTarget: calls.resolve,
  windowOpenInMain: calls.inMain,
  windowTeamContentRoot: vi.fn(async () => "/home/me/work/acme/docs/content"),
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
vi.mock("@/shared/lib/current-window", async (original) => ({
  ...(await original<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => calls.main,
}));

import { resetMoveCommandsForTests } from "@/shared/windows/move-commands";
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";

const ROOT = "/home/me/work/acme/docs/content";

beforeEach(() => {
  calls.main = false;
  calls.resolve.mockImplementation(async (_page: string, candidate: string) => {
    if (candidate !== "plans/a.html") throw new Error("File not found");
    return { path: `${ROOT}/plans/a.html`, org: "acme", team: "docs" };
  });
});
afterEach(() => {
  vi.clearAllMocks();
  resetMoveCommandsForTests();
});

it.each([
  [{ path: "plans/a.html" }, {}],
  [{ path: "plans/a.html", newTab: true }, { openInNewTab: true }],
  [
    { path: "plans/a.html#story/x", preview: false },
    { openInNewTab: true, hash: "#story/x" },
  ],
])("sends %j to main and opens nothing here", async (args, options) => {
  const result = await bridge.openFile(args, { docPath: `${ROOT}/index.html` });
  expect(calls.inMain).toHaveBeenCalledExactlyOnceWith({
    team: "acme:docs",
    path: "plans/a.html",
    ...options,
  });
  expect(calls.open).not.toHaveBeenCalled();
  expect(result).toEqual({ path: `${ROOT}/plans/a.html`, org: "acme", team: "docs" });
});

it("main opens in its own viewer (control)", async () => {
  calls.main = true;
  await bridge.openFile({ path: "plans/a.html" }, { docPath: `${ROOT}/index.html` });
  expect(calls.open).toHaveBeenCalledOnce();
  expect(calls.inMain).not.toHaveBeenCalled();
});
