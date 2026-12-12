// SPDX-License-Identifier: MIT
import { VERB_REGISTRY } from "./verb-registry.generated";

/** The server id of the app's own MCP, which `mcp.call` serves in-process. */
export const IN_PROCESS_SERVER = "codesense";

export type McpCallErrorCode =
  | "not-granted"
  | "unknown-server"
  | "needs-login"
  | "tool-refused"
  | "upstream"
  | "timeout";

/** The error a page sees: the shape of Rust's `McpCallError::to_value`. */
export interface McpCallError {
  status: "error";
  error: McpCallErrorCode;
  message: string;
  server?: string;
}

export const mcpCallError = (
  error: McpCallErrorCode,
  message: string,
  server?: string,
): McpCallError => ({ status: "error", error, message, ...(server ? { server } : {}) });

/** The `{content, structuredContent?, isError}` result of an MCP tool. */
export interface McpToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError: boolean;
}

/** Whether `error` is the dispatcher refusing the frame's grant. */
export const isGrantDenial = (reason: unknown): boolean => reason === "denied: grant";

/**
 * The page verb a `codesense` tool runs as: the registered read-class verb whose MCP twin is
 * `tool`. The `mcp.*` verbs are never their own target, and `commands.run` is read-class but runs
 * a command. `describe_setup` twins two verbs; the first by name (`setup`) wins. Mirrors
 * `verbs::mcp_call::in_process_verb` in Rust.
 */
export function inProcessVerb(tool: string): string | null {
  return (
    VERB_REGISTRY.find(
      (verb) =>
        verb.class === "read" &&
        !verb.name.startsWith("mcp.") &&
        verb.grant !== "commands:run" &&
        verb.mcpTwin === tool,
    )?.name ?? null
  );
}

/** A verb's result as an MCP tool result: the text, plus the object itself as structured content. */
export function toolResult(value: unknown): McpToolResult {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
  const structured =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? { structuredContent: value as Record<string, unknown> }
      : {};
  return { content: [{ type: "text", text }], ...structured, isError: false };
}

/** A verb that failed, as an MCP tool's own failure: a result with `isError`. */
export const toolFailure = (error: unknown): McpToolResult => ({
  content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
  isError: true,
});
