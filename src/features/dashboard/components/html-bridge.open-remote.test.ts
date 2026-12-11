// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";

// A page's openFile of a file merged on the team's remote but not on this Mac yet shows it
// read-only from the remote (D74); every other refusal stays as it was.
const calls = vi.hoisted(() => ({ resolve: vi.fn(), upstream: vi.fn(), open: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  bridgeResolveOpenTarget: calls.resolve,
  bridgeOpenTargetUpstream: calls.upstream,
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
import { useRemoteFileView } from "@/features/viewer/lib/remote-file-view";
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";

const ctx = { docPath: "/ctx/a/index.html" };
const remote = {
  path: "/ctx/a/design/mockup.html",
  org: "acme/api",
  team: "dev",
  contentRoot: "/ctx/a",
  branch: "origin/main",
  text: "<h1>mockup</h1>",
};

beforeEach(() => {
  vi.resetAllMocks();
  useRemoteFileView.setState({ file: null });
});

it("shows a file the clone lacks from the team's remote, and opens nothing on disk", async () => {
  calls.resolve.mockRejectedValue(new Error("not-found: /ctx/a/design/mockup.html"));
  calls.upstream.mockResolvedValue(remote);
  await expect(bridge.openFile({ path: "design/mockup.html" }, ctx)).resolves.toEqual({
    path: remote.path,
    org: "acme/api",
    team: "dev",
  });
  expect(calls.upstream).toHaveBeenCalledWith(
    "/ctx/a/index.html",
    "design/mockup.html",
    undefined,
    undefined,
  );
  expect(useRemoteFileView.getState().file).toEqual(remote);
  expect(calls.open).not.toHaveBeenCalled();
});

it("rejects with the remote's error when the file is missing there too", async () => {
  calls.resolve.mockRejectedValue(new Error("not-found: /ctx/a/gone.html"));
  calls.upstream.mockRejectedValue(new Error("not-found: /ctx/a/gone.html"));
  await expect(bridge.openFile({ path: "gone.html" }, ctx)).rejects.toThrow(
    "not-found: /ctx/a/gone.html",
  );
  expect(useRemoteFileView.getState().file).toBeNull();
});

it("never asks the remote for a refused path", async () => {
  calls.resolve.mockRejectedValue(new Error("refused: outside the team"));
  await expect(bridge.openFile({ path: "../x.html" }, ctx)).rejects.toThrow("refused");
  expect(calls.upstream).not.toHaveBeenCalled();
});
