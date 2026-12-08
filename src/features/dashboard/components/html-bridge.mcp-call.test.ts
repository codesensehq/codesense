// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";
const commands = vi.hoisted(() => ({
  mcpCall: vi.fn(),
  mcpTools: vi.fn(),
  mcpInProcessTools: vi.fn(),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...commands,
}));
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";
const ctx = (runVerb?: (verb: string, args: unknown) => Promise<unknown>) =>
  ({ docPath: "/tile.html", frame: { frameId: "frame-1" }, runVerb }) as never;
beforeEach(() => vi.clearAllMocks());

it("mcp.call runs a codesense tool as its twinned read verb and wraps what the verb returns", async () => {
  const run = vi.fn().mockResolvedValue([{ handle: "a#1" }]);
  const result = await bridge["mcp.call"](
    { server: "codesense", tool: "list_sessions", args: {} },
    ctx(run),
  );
  expect(run).toHaveBeenCalledWith("sessions", {});
  expect(result).toEqual({
    content: [{ type: "text", text: '[{"handle":"a#1"}]' }],
    isError: false,
  });
  expect(commands.mcpCall).not.toHaveBeenCalled();
});

it("mcp.call refuses any codesense tool that is not a read twin, and runs nothing", async () => {
  const run = vi.fn();
  for (const tool of ["send_to_session", "command_run", "codesense_call_tool", "nope"]) {
    await expect(
      bridge["mcp.call"]({ server: "codesense", tool }, ctx(run)),
      tool,
    ).resolves.toMatchObject({
      status: "error",
      error: "tool-refused",
    });
  }
  expect(run).not.toHaveBeenCalled();
});

it("mcp.call reports a failing twinned verb as an isError result", async () => {
  const run = vi.fn().mockRejectedValue(new Error("denied: grant"));
  await expect(
    bridge["mcp.call"]({ server: "codesense", tool: "list_sessions" }, ctx(run)),
  ).resolves.toEqual({ content: [{ type: "text", text: "denied: grant" }], isError: true });
});

it("mcp.call sends any other server to the host with the frame identity", async () => {
  commands.mcpCall.mockResolvedValue({ status: "error", error: "unknown-server", message: "no" });
  await expect(
    bridge["mcp.call"]({ server: "gmail", tool: "search", args: { q: "x" } }, ctx()),
  ).resolves.toMatchObject({ error: "unknown-server" });
  expect(commands.mcpCall).toHaveBeenCalledWith("gmail", "search", { q: "x" }, "frame-1");
});

it("mcp.call defaults the tool's args to an empty object", async () => {
  commands.mcpCall.mockResolvedValue({});
  await bridge["mcp.call"]({ server: "gmail", tool: "inbox" }, ctx());
  expect(commands.mcpCall).toHaveBeenCalledWith("gmail", "inbox", {}, "frame-1");
});

it("mcp.call refuses malformed arguments before anything runs", async () => {
  const run = vi.fn();
  await expect(bridge["mcp.call"]({ tool: "x" }, ctx(run))).rejects.toThrow(
    "mcp.call: server is required",
  );
  await expect(bridge["mcp.call"]({ server: "gmail" }, ctx(run))).rejects.toThrow(
    "mcp.call: tool is required",
  );
  await expect(
    bridge["mcp.call"]({ server: "gmail", tool: "x", args: [] }, ctx(run)),
  ).rejects.toThrow("mcp.call: args must be an object");
  await expect(
    bridge["mcp.call"]({ server: "gmail", tool: "x", token: "t" }, ctx(run)),
  ).rejects.toThrow("mcp.call: unknown field");
  expect(run).not.toHaveBeenCalled();
  expect(commands.mcpCall).not.toHaveBeenCalled();
});

it("mcp.tools lists codesense's tools from the host and any other server's through its command", async () => {
  commands.mcpInProcessTools.mockResolvedValue({ tools: [{ name: "list_sessions" }] });
  commands.mcpTools.mockResolvedValue({ status: "error", error: "needs-login", server: "gmail" });
  await expect(bridge["mcp.tools"]({ server: "codesense" }, ctx())).resolves.toEqual({
    tools: [{ name: "list_sessions" }],
  });
  expect(commands.mcpInProcessTools).toHaveBeenCalledWith("frame-1");
  await expect(bridge["mcp.tools"]({ server: "gmail" }, ctx())).resolves.toMatchObject({
    error: "needs-login",
  });
  expect(commands.mcpTools).toHaveBeenCalledWith("gmail", "frame-1");
  await expect(bridge["mcp.tools"]({ server: "gmail", x: 1 }, ctx())).rejects.toThrow(
    "mcp.tools: unknown field",
  );
});
