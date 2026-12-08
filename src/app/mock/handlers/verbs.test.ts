// SPDX-License-Identifier: MIT
import { expect, it } from "vitest";
import { verbHandlers } from "./verbs";

it("mock mode has no MCP servers: a hub call and a hub tool list answer unknown-server", async () => {
  for (const command of ["mcp_call", "mcp_tools"] as const)
    expect(await verbHandlers[command]({ server: "gmail" })).toMatchObject({
      status: "error",
      error: "unknown-server",
    });
});

it("mock mode lists codesense's read twins and never a write tool or the meta tools", async () => {
  const { tools } = (await verbHandlers.mcp_in_process_tools({})) as { tools: { name: string }[] };
  const names = tools.map((t) => t.name);
  expect(names).toContain("list_sessions");
  expect(names).not.toContain("send_to_session");
  expect(names).not.toContain("codesense_call_tool");
});
