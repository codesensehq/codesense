// SPDX-License-Identifier: MIT
// The Inbox glance example tile, against fixture MCP servers: data, empty, needs-login,
// needs-approval, error with Retry, the headers-only fallback, and that it never handles a token
// or a message body.
import { readFileSync } from "node:fs";
import type { FakeMcpServer } from "../frame-security/fixtures/fake-tauri";
import { expect, test, type MountedPane, type PaneFixtures } from "./harness";

const PANE = "codesense-docs/getting-started/content/examples/dashboards/inbox-glance.html";
const SERVER = "google-workspace";
const UNREAD = { query: "is:unread in:inbox" };
const INBOX = { query: "in:inbox" };

type Props = Record<string, unknown>;
const tool = (name: string, properties: Props, required: string[] = []) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties, required },
  readOnly: true,
});
const searchTool = (
  extra: Props = { include_headers: { type: "boolean" } },
  required = ["query"],
) =>
  tool(
    "search_gmail_messages",
    { query: {}, user_google_email: {}, page_size: {}, page_token: {}, ...extra },
    required,
  );
const batchTool = tool("get_gmail_messages_content_batch", {
  message_ids: {},
  user_google_email: {},
  format: {},
});
const text = (value: string) => ({ content: [{ type: "text", text: value }], isError: false });

/** A search answer in workspace-mcp's shape; `headers` adds Subject, From, Date and a Snippet. */
function found(query: string, messages: Array<[string, string, string, string]>, headers = true) {
  if (!messages.length) return text(`No messages found for query: '${query}'`);
  const lines = [`Found ${messages.length} messages matching '${query}':`, ""];
  messages.forEach(([id, from, subject, date], i) => {
    lines.push(`  ${i + 1}. Message ID: ${id}`);
    if (headers)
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

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toUTCString();
const NEWEST: Array<[string, string, string, string]> = [
  ["m1", "Ada Lovelace <ada@example.com>", "Engine notes", minutesAgo(5)],
  ["m2", "grace@example.com", "Compiler review", minutesAgo(180)],
];
const unread = (n: number) =>
  found(
    UNREAD.query,
    Array.from({ length: n }, (_, i) => [`u${i}`, "x@example.com", "s", minutesAgo(1)]),
    false,
  );

function server(calls: FakeMcpServer["calls"], tools = [searchTool(), batchTool]): FakeMcpServer {
  return { tools: { tools }, calls };
}

const mount = (
  mountPane: (path: string, fixtures?: PaneFixtures) => Promise<MountedPane>,
  mcp: NonNullable<PaneFixtures["mcp"]>,
) => mountPane(PANE, { mcp, theme: { scheme: "light" } });

const mcpCalls = (pane: MountedPane) =>
  pane.page.evaluate(() =>
    (window as any).calls
      .filter((c: [string, unknown]) => c[0] === "mcp_call")
      .map((c: [string, any]) => ({ tool: c[1].tool, args: c[1].args })),
  );

test("data: the unread count and the newest messages, then Refresh fetches again", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, {
    [SERVER]: server({
      search_gmail_messages: [
        { when: UNREAD, results: [unread(3), unread(4)] },
        { when: INBOX, results: [found(INBOX.query, NEWEST)] },
      ],
    }),
  });
  const { frame } = pane;
  await expect(frame.locator("#unread")).toHaveText("3unread");
  await expect(frame.locator("#list li")).toHaveCount(2);
  await expect(frame.locator("#list li").nth(0).locator(".from")).toHaveText("Ada Lovelace");
  await expect(frame.locator("#list li").nth(0).locator(".subject")).toHaveText("Engine notes");
  await expect(frame.locator("#list li").nth(0).locator(".when")).toHaveText(/^[56]m$/);
  await expect(frame.locator("#list li").nth(1).locator(".from")).toHaveText("grace@example.com");
  await expect(frame.locator("#list li").nth(1).locator(".when")).toHaveText("3h");
  await expect(frame.locator("body")).not.toContainText("BODY-PREVIEW-NEVER-SHOWN");
  await expect(frame.locator("#state")).toHaveAttribute("data-state", "data");

  const first = await mcpCalls(pane);
  expect(first).toHaveLength(2);
  expect(first).toContainEqual({
    tool: "search_gmail_messages",
    args: { query: "in:inbox", page_size: 10, include_headers: true },
  });
  expect(first).toContainEqual({
    tool: "search_gmail_messages",
    args: { query: "is:unread in:inbox", page_size: 100 },
  });

  await frame.getByRole("button", { name: "Refresh" }).click();
  await expect(frame.locator("#unread")).toHaveText("4unread");
  expect(await mcpCalls(pane)).toHaveLength(4);
});

test("empty: an empty inbox says so", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: server({
      search_gmail_messages: [
        { when: UNREAD, results: [found(UNREAD.query, [])] },
        { when: INBOX, results: [found(INBOX.query, [])] },
      ],
    }),
  });
  await expect(pane.frame.locator("#state")).toHaveText("No messages in the inbox.");
  await expect(pane.frame.locator("#unread")).toHaveText("0unread");
  await expect(pane.frame.locator("#list li")).toHaveCount(0);
});

test("needs-login: no credential asks for mcp_login", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: {
      tools: {
        status: "error",
        error: "needs-login",
        message: "The google-workspace server needs the person to sign in first.",
        server: SERVER,
      },
    },
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-login");
  await expect(state).toContainText(`Log in to ${SERVER}`);
  await expect(state).toContainText(`mcp_login ${SERVER}`);
  await expect(state.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("needs-approval: an unapproved command server asks for mcp_approve", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: {
      tools: {
        status: "error",
        error: "upstream",
        message: `${SERVER} starts a command the person has not approved; see mcp_approve`,
      },
    },
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-approval");
  await expect(state).toContainText(`Approve ${SERVER}`);
  await expect(state).toContainText(`mcp_approve ${SERVER}`);
});

test("tool-refused: the server's reason shows", async ({ mountPane }) => {
  const refused = {
    status: "error",
    error: "tool-refused",
    message: "search_gmail_messages is not in this team's read_tools for google-workspace.",
  };
  const pane = await mount(mountPane, {
    [SERVER]: server({
      search_gmail_messages: [
        { when: UNREAD, results: [refused] },
        { when: INBOX, results: [refused] },
      ],
    }),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "tool-refused");
  await expect(state).toContainText(`${SERVER} refused the tool.`);
  await expect(state).toContainText("is not in this team's read_tools for google-workspace.");
  await expect(state).not.toContainText("List the tile's tools");
});

test("error: a timeout shows why with Retry, and Retry loads", async ({ mountPane }) => {
  const timeout = {
    status: "error",
    error: "timeout",
    message: "The server did not answer in time.",
  };
  const pane = await mount(mountPane, {
    [SERVER]: server({
      search_gmail_messages: [
        { when: UNREAD, results: [timeout, unread(1)] },
        { when: INBOX, results: [found(INBOX.query, NEWEST)] },
      ],
    }),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "error");
  await expect(state).toContainText("did not answer in time");
  await state.getByRole("button", { name: "Retry" }).click();
  await expect(pane.frame.locator("#unread")).toHaveText("1unread");
  await expect(pane.frame.locator("#list li")).toHaveCount(2);
});

test("an unknown server and a missing address each say what to do", async ({ mountPane }) => {
  const unknown = await mount(mountPane, {});
  await expect(unknown.frame.locator("#state")).toHaveAttribute("data-state", "not-set-up");
  await expect(unknown.frame.locator("#state")).toContainText("config/mcp-servers.yml");

  const email = await mount(mountPane, {
    [SERVER]: server({}, [searchTool(undefined, ["query", "user_google_email"]), batchTool]),
  });
  await expect(email.frame.locator("#state")).toHaveAttribute("data-state", "needs-email");
  await expect(email.frame.locator("#state")).toContainText("USER_EMAIL");
});

test("without include_headers it reads headers only, never a body", async ({ mountPane }) => {
  const batch = text(
    [
      "Retrieved 2 messages:",
      "",
      "Message ID: m1",
      "Subject: Engine notes",
      "From: Ada Lovelace <ada@example.com>",
      `Date: ${minutesAgo(5)}`,
      "--- BODY ---",
      "Subject: BODY-LINE-NEVER-SHOWN",
      "",
      "---",
      "",
      "Message ID: m2",
      "Subject: Compiler review",
      "From: grace@example.com",
      `Date: ${minutesAgo(180)}`,
    ].join("\n"),
  );
  const pane = await mount(mountPane, {
    [SERVER]: server(
      {
        search_gmail_messages: [
          { when: UNREAD, results: [unread(2)] },
          { when: INBOX, results: [found(INBOX.query, NEWEST, false)] },
        ],
        get_gmail_messages_content_batch: [{ results: [batch] }],
      },
      [searchTool({}), batchTool],
    ),
  });
  const { frame } = pane;
  await expect(frame.locator("#list li .subject")).toHaveText(["Engine notes", "Compiler review"]);
  await expect(frame.locator("body")).not.toContainText("NEVER-SHOWN");
  expect(await mcpCalls(pane)).toContainEqual({
    tool: "get_gmail_messages_content_batch",
    args: { message_ids: ["m1", "m2"], format: "metadata" },
  });
});

test("the tile holds no token and asks for none", async ({ mountPane }) => {
  const source = readFileSync(PANE, "utf8");
  expect(source).not.toMatch(/authorization|bearer|access_token|api[_-]?key|password/i);
  const pane = await mount(mountPane, {
    [SERVER]: server({
      search_gmail_messages: [
        { when: UNREAD, results: [unread(1)] },
        { when: INBOX, results: [found(INBOX.query, NEWEST)] },
      ],
    }),
  });
  await expect(pane.frame.locator("#list li")).toHaveCount(2);
  const sent = JSON.stringify(await mcpCalls(pane));
  expect(sent).not.toMatch(/token|authorization|bearer/i);
});
