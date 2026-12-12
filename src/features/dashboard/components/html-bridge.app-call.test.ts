// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";
const commands = vi.hoisted(() => ({ appCall: vi.fn(), appCancel: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...commands,
}));
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";
const ctx = { docPath: "/apps/mail/tiles/mail.html", frame: { frameId: "frame-1" } } as never;
beforeEach(() => vi.clearAllMocks());

it("app.call sends the verb, its args and why to the host with the frame identity", async () => {
  commands.appCall.mockResolvedValue({ status: "ok", result: { content: [], isError: false } });
  await expect(
    bridge["app.call"]({ verb: "mail.draft", args: { to: "ada@example.com" }, why: "reply" }, ctx),
  ).resolves.toMatchObject({ status: "ok" });
  expect(commands.appCall).toHaveBeenCalledWith(
    "mail.draft",
    { to: "ada@example.com" },
    "reply",
    "frame-1",
  );
});

it("app.call refuses bad input before the host", async () => {
  for (const bad of [
    {},
    { verb: "mail.draft", args: [1] },
    { verb: "mail.draft", why: 3 },
    { verb: "mail.draft", tool: "x" },
  ]) {
    await expect(bridge["app.call"](bad, ctx), JSON.stringify(bad)).rejects.toThrow(/app.call/);
  }
  expect(commands.appCall).not.toHaveBeenCalled();
});

it("app.cancel names the held verb", async () => {
  commands.appCancel.mockResolvedValue({ status: "ok", cancelled: true });
  await expect(bridge["app.cancel"]({ verb: "mail.send" }, ctx)).resolves.toEqual({
    status: "ok",
    cancelled: true,
  });
  expect(commands.appCancel).toHaveBeenCalledWith("mail.send", "frame-1");
});
