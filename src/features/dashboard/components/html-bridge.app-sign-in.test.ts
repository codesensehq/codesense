// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";
const commands = vi.hoisted(() => ({ appSignIn: vi.fn(), appSources: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...commands,
}));
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";
const ctx = { docPath: "/apps/work/tiles/today.html", frame: { frameId: "frame-1" } } as never;
beforeEach(() => vi.clearAllMocks());

it("app.signIn names the source to sign in to, or none for the tile's only source", async () => {
  commands.appSignIn.mockResolvedValue({ status: "ok", started: true, signedIn: false });
  await bridge["app.signIn"]({ server: "calendar" }, ctx);
  expect(commands.appSignIn).toHaveBeenLastCalledWith("calendar", "frame-1");
  await bridge["app.signIn"](undefined, ctx);
  expect(commands.appSignIn).toHaveBeenLastCalledWith(undefined, "frame-1");
  await bridge["app.signIn"]({}, ctx);
  expect(commands.appSignIn).toHaveBeenLastCalledWith(undefined, "frame-1");
});

it("app.signIn refuses bad input before the host", async () => {
  for (const bad of [{ server: "" }, { server: 3 }, { server: "mail", tool: "x" }]) {
    await expect(bridge["app.signIn"](bad, ctx), JSON.stringify(bad)).rejects.toThrow(/app.signIn/);
  }
  expect(commands.appSignIn).not.toHaveBeenCalled();
});

it("app.sources answers each source with its own sign-in state", async () => {
  const sources = [
    { server: "mail", signIn: { state: "needs-sign-in", checkedAt: 10 } },
    { server: "calendar", signIn: { state: "signed-in", checkedAt: 12 } },
  ];
  commands.appSources.mockResolvedValue({ status: "ok", sources });
  await expect(bridge["app.sources"](undefined, ctx)).resolves.toEqual({ status: "ok", sources });
  expect(commands.appSources).toHaveBeenCalledWith("frame-1");
  await expect(bridge["app.sources"]({ server: "mail" }, ctx)).rejects.toThrow(/app.sources/);
});
