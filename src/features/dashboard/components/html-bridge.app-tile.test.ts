// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";
const commands = vi.hoisted(() => ({ appRead: vi.fn(), appView: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...commands,
}));
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";
const ctx = { docPath: "/apps/inbox/tiles/inbox.html", frame: { frameId: "frame-1" } } as never;
beforeEach(() => vi.clearAllMocks());

it("app.read sends the tool and its args to the host with the frame identity", async () => {
  commands.appRead.mockResolvedValue({ content: [], isError: false });
  await expect(bridge["app.read"]({ tool: "search", args: { q: "x" } }, ctx)).resolves.toEqual({
    content: [],
    isError: false,
  });
  expect(commands.appRead).toHaveBeenCalledWith("search", { q: "x" }, "frame-1");
});

it("app.read defaults args to an empty object and refuses bad input before the host", async () => {
  await bridge["app.read"]({ tool: "search" }, ctx);
  expect(commands.appRead).toHaveBeenCalledWith("search", {}, "frame-1");
  commands.appRead.mockClear();
  for (const bad of [{}, { tool: "search", args: [1] }, { tool: "search", server: "other" }]) {
    await expect(bridge["app.read"](bad, ctx), JSON.stringify(bad)).rejects.toThrow(/app.read/);
  }
  expect(commands.appRead).not.toHaveBeenCalled();
});

it("app.view hands the whole view to the host and refuses one without rows", async () => {
  commands.appView.mockResolvedValue({ status: "ok", rows: 1, cached: 1 });
  const view = {
    collection: "inbox-threads",
    rows: [{ id: "t1", subject: "Hello" }],
    query: { q: "in:inbox" },
    selected: "t1",
    state: { tab: "important" },
  };
  await expect(bridge["app.view"](view, ctx)).resolves.toEqual({
    status: "ok",
    rows: 1,
    cached: 1,
  });
  expect(commands.appView).toHaveBeenCalledWith(view, "frame-1");
  commands.appView.mockClear();
  for (const bad of [
    { collection: "inbox-threads" },
    { rows: [] },
    { collection: "inbox-threads", rows: [], extra: 1 },
  ]) {
    await expect(bridge["app.view"](bad, ctx), JSON.stringify(bad)).rejects.toThrow(/app.view/);
  }
  expect(commands.appView).not.toHaveBeenCalled();
});
