// SPDX-License-Identifier: MIT
// The Gmail sync example tile, against a fixture MCP server and the mock records store: it writes
// only changed rows, its own subscription sees each delta, and it records needs-login,
// needs-approval and error in the sync-status record. It never asks for a body or a snippet.
import { readFileSync } from "node:fs";
import type { FakeMcpServer } from "../frame-security/fixtures/fake-tauri";
import { expect, test, type MountedPane, type PaneFixtures } from "./harness";

const PANE = "codesense-docs/getting-started/content/examples/dashboards/gmail-sync.html";
const SCHEMA =
  "codesense-docs/getting-started/content/examples/dashboards/schema/mcp-gmail-inbox.yaml";
const SERVER = "google-workspace";
const COLLECTION = "mcp-gmail-inbox";
const INBOX = { query: "in:inbox" };
const UNREAD = { query: "is:unread in:inbox" };

type Props = Record<string, unknown>;
const tool = (name: string, properties: Props, required: string[] = []) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties, required },
  readOnly: true,
});
const searchTool = tool(
  "search_gmail_messages",
  {
    query: {},
    user_google_email: {},
    page_size: {},
    page_token: {},
    include_headers: { type: "boolean" },
  },
  ["query"],
);
const batchTool = tool("get_gmail_messages_content_batch", {
  message_ids: {},
  user_google_email: {},
  format: {},
});
const text = (value: string) => ({ content: [{ type: "text", text: value }], isError: false });

/** A search answer in workspace-mcp's shape: ids, links and thread ids only. */
function found(query: string, ids: string[]) {
  if (!ids.length) return text(`No messages found for query: '${query}'`);
  const lines = [`Found ${ids.length} messages matching '${query}':`, ""];
  ids.forEach((id, i) =>
    lines.push(
      `  ${i + 1}. Message ID: ${id}`,
      `     Web Link: https://mail.example/${id}`,
      `     Thread ID: t-${id}`,
      "",
    ),
  );
  return text(lines.join("\n"));
}

const MAIL: Record<string, [string, string, string]> = {
  m1: ["Ada Lovelace <ada@example.com>", "Engine notes", "Tue, 08 Dec 2026 10:00:00 +0000"],
  m2: ["grace@example.com", "Compiler review", "Tue, 08 Dec 2026 07:00:00 +0000"],
  m3: ["Alan <alan@example.com>", "Tea at four", "Tue, 08 Dec 2026 11:00:00 +0000"],
};
/** A metadata batch answer for `ids`, with a body section that must never be read. */
function metadata(ids: string[]) {
  const blocks = ids.map((id) =>
    [
      `Message ID: ${id}`,
      `Subject: ${MAIL[id][1]}`,
      `From: ${MAIL[id][0]}`,
      `Date: ${MAIL[id][2]}`,
      "--- BODY ---",
      "Subject: BODY-LINE-NEVER-STORED",
      "",
      "---",
    ].join("\n"),
  );
  return text([`Retrieved ${ids.length} messages:`, "", ...blocks].join("\n"));
}

type Pass = { inbox: string[]; unread: string[] };
/** A server whose answers move through `passes`, one pass per check (the last repeats). */
function server(passes: Pass[]): FakeMcpServer {
  return {
    tools: { tools: [searchTool, batchTool] },
    calls: {
      search_gmail_messages: [
        { when: INBOX, results: passes.map((p) => found(INBOX.query, p.inbox)) },
        { when: UNREAD, results: passes.map((p) => found(UNREAD.query, p.unread)) },
      ],
      get_gmail_messages_content_batch: [
        {
          results: passes
            .map((p, i) =>
              p.inbox.filter((id) => !passes.slice(0, i).some((q) => q.inbox.includes(id))),
            )
            .filter((ids) => ids.length)
            .map(metadata),
        },
      ],
    },
  };
}

const mount = (
  mountPane: (path: string, fixtures?: PaneFixtures) => Promise<MountedPane>,
  mcp: NonNullable<PaneFixtures["mcp"]>,
) => mountPane(PANE, { mcp, records: [], theme: { scheme: "light" } });

type Call = [string, any];
const allCalls = (pane: MountedPane) => pane.page.evaluate(() => (window as any).calls as Call[]);
const mcpCalls = async (pane: MountedPane) =>
  (await allCalls(pane))
    .filter((c) => c[0] === "mcp_call")
    .map((c) => ({ tool: c[1].tool, args: c[1].args }));
/** The tile's record writes, in order: `[operation, id, fields]`. */
const writes = async (pane: MountedPane) =>
  (await allCalls(pane))
    .filter(
      (c) =>
        c[0] === "records_call" &&
        c[1].args?.collection === COLLECTION &&
        ["create", "setFields", "delete", "write"].includes(c[1].operation),
    )
    .map((c) => [c[1].operation, c[1].args.id, c[1].args.fields] as [string, string, any]);
/** The sync-status record's fields, from every write to it. */
const status = async (pane: MountedPane) =>
  Object.assign(
    {},
    ...(await writes(pane)).filter(([, id]) => id === "sync-status").map(([, , f]) => f),
  );

test("live delta: new mail lands as one new row and a read flips one field", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, {
    [SERVER]: server([
      { inbox: ["m1", "m2"], unread: ["m1"] },
      { inbox: ["m3", "m1", "m2"], unread: ["m3"] },
    ]),
  });
  const { frame } = pane;
  const summary = frame.locator("#summary");
  await expect(summary).toContainText("2 messages · 1 unread");
  await expect(frame.locator("#state")).toHaveAttribute("data-state", "ok");

  const first = await writes(pane);
  expect(first.filter(([op]) => op === "create").map(([, id]) => id)).toEqual([
    "m1",
    "m2",
    "sync-status",
  ]);
  expect(first.find(([, id]) => id === "m1")![2]).toEqual({
    threadId: "t-m1",
    from: "Ada Lovelace <ada@example.com>",
    subject: "Engine notes",
    date: "2026-12-08T10:00:00.000Z",
    unread: true,
    labels: ["INBOX", "UNREAD"],
  });
  expect(await status(pane)).toMatchObject({ kind: "status", state: "ok", unreadCount: 1 });
  expect(JSON.stringify(first)).not.toContain("NEVER-STORED");

  await frame.getByRole("button", { name: "Sync now" }).click();
  await expect(summary).toContainText("3 messages · 1 unread");
  const second = (await writes(pane)).slice(first.length);
  expect(second).toEqual([
    [
      "create",
      "m3",
      {
        threadId: "t-m3",
        from: "Alan <alan@example.com>",
        subject: "Tea at four",
        date: "2026-12-08T11:00:00.000Z",
        unread: true,
        labels: ["INBOX", "UNREAD"],
      },
    ],
    ["setFields", "m1", { unread: false, labels: ["INBOX"] }],
  ]);

  // Metadata is fetched for new ids only, never with include_headers (which adds a snippet).
  const calls = await mcpCalls(pane);
  expect(calls.filter((c) => c.tool === "get_gmail_messages_content_batch")).toEqual([
    {
      tool: "get_gmail_messages_content_batch",
      args: { message_ids: ["m1", "m2"], format: "metadata" },
    },
    { tool: "get_gmail_messages_content_batch", args: { message_ids: ["m3"], format: "metadata" } },
  ]);
  for (const c of calls) expect(c.args).not.toHaveProperty("include_headers");
  expect(calls).toContainEqual({
    tool: "search_gmail_messages",
    args: { query: "in:inbox", page_size: 25 },
  });
});

test("a row stored without headers gets them on a later check", async ({ mountPane }) => {
  // The first batch answer leaves m2 out; the next one has it.
  const pane = await mount(mountPane, {
    [SERVER]: {
      tools: { tools: [searchTool, batchTool] },
      calls: {
        search_gmail_messages: [
          { when: INBOX, results: [found(INBOX.query, ["m1", "m2"])] },
          { when: UNREAD, results: [found(UNREAD.query, [])] },
        ],
        get_gmail_messages_content_batch: [{ results: [metadata(["m1"]), metadata(["m2"])] }],
      },
    },
  });
  const { frame } = pane;
  await expect(frame.locator("#summary")).toContainText("2 messages · 0 unread");
  const first = await writes(pane);
  expect(first.find(([, id]) => id === "m2")![2]).toMatchObject({ from: null, subject: null });

  await frame.getByRole("button", { name: "Sync now" }).click();
  await expect
    .poll(async () => (await writes(pane)).slice(first.length))
    .toEqual([
      [
        "setFields",
        "m2",
        { from: "grace@example.com", subject: "Compiler review", date: "2026-12-08T07:00:00.000Z" },
      ],
    ]);
  // Only the row that lacked headers was asked for again.
  expect(
    (await mcpCalls(pane))
      .filter((c) => c.tool === "get_gmail_messages_content_batch")
      .map((c) => c.args.message_ids),
  ).toEqual([["m1", "m2"], ["m2"]]);
});

test("quiet: an unchanged inbox writes nothing, and a message that leaves is removed", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, {
    [SERVER]: server([
      { inbox: ["m1", "m2"], unread: [] },
      { inbox: ["m1", "m2"], unread: [] },
      { inbox: ["m1"], unread: [] },
    ]),
  });
  const { frame } = pane;
  await expect(frame.locator("#summary")).toContainText("2 messages · 0 unread");
  const before = (await writes(pane)).length;
  const sync = frame.getByRole("button", { name: "Sync now" });

  await sync.click();
  await expect(sync).toBeEnabled();
  await expect.poll(async () => (await mcpCalls(pane)).length).toBeGreaterThanOrEqual(5);
  expect((await writes(pane)).length).toBe(before);

  await sync.click();
  await expect(frame.locator("#summary")).toContainText("1 message · 0 unread");
  expect((await writes(pane)).slice(before)).toEqual([["delete", "m2", undefined]]);
});

test("empty: an empty inbox syncs to no rows and an ok status", async ({ mountPane }) => {
  const pane = await mount(mountPane, { [SERVER]: server([{ inbox: [], unread: [] }]) });
  await expect(pane.frame.locator("#summary")).toContainText("0 messages · 0 unread");
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "ok");
  expect((await writes(pane)).map(([op, id]) => [op, id])).toEqual([["create", "sync-status"]]);
  expect(await status(pane)).toMatchObject({ state: "ok", unreadCount: 0, message: "" });
});

test("needs-login: no credential says so and records it in the status", async ({ mountPane }) => {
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
  await expect(state).toContainText(`mcp_login ${SERVER}`);
  await expect.poll(async () => (await status(pane)).state).toBe("needs-login");
  expect((await status(pane)).message).toContain(`mcp_login ${SERVER}`);
  expect(await status(pane)).not.toHaveProperty("lastSyncAt");
});

test("needs-approval: an unapproved command server records needs-approval", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, {
    [SERVER]: {
      tools: {
        status: "error",
        error: "upstream",
        message: `${SERVER} starts a command the person has not approved; see mcp_approve`,
      },
    },
  });
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "needs-approval");
  await expect.poll(async () => (await status(pane)).state).toBe("needs-approval");
  expect((await status(pane)).message).toContain(`mcp_approve ${SERVER}`);
});

test("error: a timeout records error, and Sync now recovers to ok", async ({ mountPane }) => {
  const timeout = {
    status: "error",
    error: "timeout",
    message: "The server did not answer in time.",
  };
  const pane = await mount(mountPane, {
    [SERVER]: {
      tools: { tools: [searchTool, batchTool] },
      calls: {
        search_gmail_messages: [
          { when: INBOX, results: [timeout, found(INBOX.query, ["m1"])] },
          { when: UNREAD, results: [found(UNREAD.query, [])] },
        ],
        get_gmail_messages_content_batch: [{ results: [metadata(["m1"])] }],
      },
    },
  });
  const { frame } = pane;
  await expect(frame.locator("#state")).toHaveAttribute("data-state", "error");
  await expect(frame.locator("#state")).toContainText("did not answer in time");
  await expect.poll(async () => (await status(pane)).state).toBe("error");
  await frame.getByRole("button", { name: "Sync now" }).click();
  await expect(frame.locator("#summary")).toContainText("1 message · 0 unread");
  await expect.poll(async () => (await status(pane)).state).toBe("ok");
  expect((await status(pane)).message).toBe("");
});

test("the tile and its schema hold no token, and the schema stays Private", async () => {
  const source = readFileSync(PANE, "utf8");
  expect(source).not.toMatch(/authorization|bearer|access_token|api[_-]?key|password/i);
  expect(source).toMatch(/content="[^"]*records:write:own[^"]*"/);
  expect(source).not.toMatch(/records:(read|write):team/);
  const schema = readFileSync(SCHEMA, "utf8");
  expect(schema).toMatch(/^collection: mcp-gmail-inbox$/m);
  expect(schema).toMatch(/^scope: private$/m);
});
