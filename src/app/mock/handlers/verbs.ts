// SPDX-License-Identifier: MIT
import { VERB_REGISTRY } from "@/features/dashboard/lib/verb-registry.generated";
import { inProcessVerb } from "@/features/dashboard/lib/mcp-call";
import type { HandlerRegistry } from "../mock-router";
const unknownServer = {
  status: "error",
  error: "unknown-server",
  message: "Mock mode has no MCP servers.",
};
/** Mock mode has no native dispatcher. Its default open policy never prompts. */
export const verbHandlers: HandlerRegistry = {
  verb_dispatch: ({ verb }) =>
    VERB_REGISTRY.some((v) => v.name === verb)
      ? { status: "admit", callId: crypto.randomUUID() }
      : { status: "deny", reason: "denied: not-allowed" },
  verb_settle: () => null,
  // Mock mode holds no MCP servers: a hub server is unknown, and codesense lists the read twins.
  mcp_call: () => unknownServer,
  mcp_tools: () => unknownServer,
  mcp_in_process_tools: () => ({
    tools: [...new Set(VERB_REGISTRY.map((v) => v.mcpTwin as string | null))]
      .filter((name): name is string => name !== null && inProcessVerb(name) !== null)
      .sort()
      .map((name) => ({
        name,
        description: `Mock ${name}`,
        inputSchema: { type: "object" },
        readOnly: true,
      })),
  }),
};
