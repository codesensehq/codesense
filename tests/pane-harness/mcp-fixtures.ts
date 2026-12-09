// SPDX-License-Identifier: MIT
/**
 * Fixture MCP servers for the example tiles' pane specs: tool listings, text answers, the hub's
 * typed errors, workspace-mcp's Gmail tools and search answers, mounting a tile against them, and
 * the check that a tile's source handles no token. Fake data only.
 */
import { readFileSync } from "node:fs";
import type { FakeMcpServer } from "../frame-security/fixtures/fake-tauri";
import { expect, type MountedPane, type PaneFixtures } from "./harness";

type Props = Record<string, unknown>;
type MountPane = (path: string, fixtures?: PaneFixtures) => Promise<MountedPane>;

/** A tool as `mcp_tools` lists it. */
export const tool = (
  name: string,
  properties: Props = {},
  required: string[] = [],
  readOnly = true,
) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties, required },
  readOnly,
});

/** A tool result with one text block. */
export const text = (value: string) => ({
  content: [{ type: "text", text: value }],
  isError: false,
});

/** A server listing `tools` and answering `calls`. */
export const mcpServer = (calls: FakeMcpServer["calls"], tools: unknown[]): FakeMcpServer => ({
  tools: { tools },
  calls,
});

/** A server whose tool list fails with the hub's typed `error`. */
export const failingServer = (server: string, error: string, message: string): FakeMcpServer => ({
  tools: { status: "error", error, message, server },
});
/** No credential: the hub asks for mcp_login. */
export const needsLogin = (server: string) =>
  failingServer(server, "needs-login", `The ${server} server needs the person to sign in first.`);
/** A command server the person has not approved: the hub's upstream approval message. */
export const needsApproval = (server: string) =>
  failingServer(
    server,
    "upstream",
    `${server} starts a command the person has not approved; see mcp_approve`,
  );

// ---- workspace-mcp's Gmail tools ----
export const searchTool = (
  extra: Props = { include_headers: { type: "boolean" } },
  required = ["query"],
) =>
  tool(
    "search_gmail_messages",
    { query: {}, user_google_email: {}, page_size: {}, page_token: {}, ...extra },
    required,
  );
export const batchTool = tool("get_gmail_messages_content_batch", {
  message_ids: {},
  user_google_email: {},
  format: {},
});

/** A message in a search answer: its id alone, or `[id, from, subject, date]` with headers. */
export type FoundMessage = string | [string, string, string, string];

/** A search answer in workspace-mcp's shape. A message given with headers lists Subject, From,
 *  Date and a Snippet (which a tile must never show) when `headers` is set. */
export function found(query: string, messages: FoundMessage[], headers = true) {
  if (!messages.length) return text(`No messages found for query: '${query}'`);
  const lines = [`Found ${messages.length} messages matching '${query}':`, ""];
  messages.forEach((message, i) => {
    const [id, from, subject, date] = typeof message === "string" ? [message] : message;
    lines.push(`  ${i + 1}. Message ID: ${id}`);
    if (headers && typeof message !== "string")
      lines.push(
        `     Subject: ${subject}`,
        `     From: ${from}`,
        `     Date: ${date}`,
        "     Snippet: BODY-PREVIEW-NEVER-SHOWN",
      );
    lines.push(`     Web Link: https://mail.example/${id}`, `     Thread ID: t-${id}`, "");
  });
  return text(lines.join("\n"));
}

// ---- Mounting and reading what the tile did ----
/** Mounts the tile at `path` against `mcp`, in the light theme. */
export const mountMcpPane = (
  mountPane: MountPane,
  path: string,
  mcp: NonNullable<PaneFixtures["mcp"]>,
  fixtures: PaneFixtures = {},
) => mountPane(path, { mcp, theme: { scheme: "light" }, ...fixtures });

/** The tile's MCP calls, in order. */
export const mcpCalls = (pane: MountedPane) =>
  pane.page.evaluate(() =>
    (window as any).calls
      .filter((c: [string, unknown]) => c[0] === "mcp_call")
      .map((c: [string, any]) => ({ tool: c[1].tool, args: c[1].args })),
  ) as Promise<Array<{ tool: string; args: any }>>;

/** Words a tile that handles a token would hold. */
export const TOKEN_WORDS = /authorization|bearer|access_token|api[_-]?key|password/i;
/** The tile's source holds none of `words`: it never handles a token. */
export function expectNoTokenIn(path: string, words: RegExp = TOKEN_WORDS): string {
  const source = readFileSync(path, "utf8");
  expect(source).not.toMatch(words);
  return source;
}
