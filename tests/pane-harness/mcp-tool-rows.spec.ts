// SPDX-License-Identifier: MIT
// The MCP tool rows example tile, against fixture MCP servers: data from structured content and
// from JSON text, empty, needs-login, needs-approval, not-granted, tool-refused, error with Retry,
// picking a tool, and that it never shows a body or secret field, handles a token or writes
// server text as HTML.
import type { FakeMcpServer } from "../frame-security/fixtures/fake-tauri";
import { expect, test, type MountedPane, type PaneFixtures } from "./harness";
import {
  expectNoTokenIn,
  failingServer,
  mcpCalls,
  mcpServer,
  mountMcpPane,
  needsApproval,
  needsLogin,
  text,
  tool,
} from "./mcp-fixtures";

const PANE = "codesense-docs/getting-started/content/examples/dashboards/mcp-tool-rows.html";
const SERVER = "my-server";

const LIST = tool("list_items", { limit: {} });
const OTHERS = [
  tool("get_item", { id: {} }, ["id"]),
  tool("create_item", { title: {} }, [], false),
];

const ITEMS = [
  {
    id: "i1",
    title: "<img src=x onerror=alert(1)>Ship the tile",
    status: "open",
    updated: "2026-12-01",
    body: "BODY-NEVER-SHOWN",
    api_token: "SECRET-NEVER-SHOWN",
  },
  {
    id: "i2",
    title: "Write the guide",
    status: "done",
    updated: "2026-12-02",
    body: "BODY-NEVER-SHOWN",
  },
];
const structured = (items: unknown[]) => ({
  content: [{ type: "text", text: JSON.stringify({ items }) }],
  structuredContent: { items },
  isError: false,
});
const server = (calls: FakeMcpServer["calls"], tools = [LIST, ...OTHERS]) =>
  mcpServer(calls, tools);
const failing = (error: string, message: string) => failingServer(SERVER, error, message);

const mount = (
  mountPane: (path: string, fixtures?: PaneFixtures) => Promise<MountedPane>,
  mcp: NonNullable<PaneFixtures["mcp"]>,
) => mountMcpPane(mountPane, PANE, mcp);

test("data: picks the list tool and shows metadata columns only, then Refresh fetches again", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, {
    [SERVER]: server({
      list_items: [{ results: [structured(ITEMS), structured(ITEMS.slice(0, 1))] }],
    }),
  });
  const { frame } = pane;
  await expect(frame.locator("#state")).toHaveAttribute("data-state", "data");
  await expect(frame.locator("#source")).toHaveText(`list_items · ${SERVER}`);
  await expect(frame.locator("thead th")).toHaveText(["id", "title", "status", "updated"]);
  await expect(frame.locator("#rows tr")).toHaveCount(2);
  await expect(frame.locator("#rows tr").nth(0).locator("td").nth(1)).toHaveText(
    "<img src=x onerror=alert(1)>Ship the tile",
  );
  await expect(frame.locator("#rows img")).toHaveCount(0);
  await expect(frame.locator("#count")).toHaveText("2");
  await expect(frame.locator("body")).not.toContainText("NEVER-SHOWN");
  expect(await mcpCalls(pane)).toEqual([{ tool: "list_items", args: {} }]);

  await frame.getByRole("button", { name: "Refresh" }).click();
  await expect(frame.locator("#rows tr")).toHaveCount(1);
  expect(await mcpCalls(pane)).toHaveLength(2);
});

test("data: rows in JSON text when the tool has no structured content", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: server({ list_items: [{ results: [text(JSON.stringify(ITEMS))] }] }),
  });
  await expect(pane.frame.locator("#rows tr")).toHaveCount(2);
  await expect(pane.frame.locator("thead th")).toHaveText(["id", "title", "status", "updated"]);
  await expect(pane.frame.locator("body")).not.toContainText("NEVER-SHOWN");
});

test("empty: no rows says so", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: server({ list_items: [{ results: [structured([])] }] }),
  });
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "empty");
  await expect(pane.frame.locator("#state")).toHaveText("The tool returned no rows.");
  await expect(pane.frame.locator("#count")).toHaveText("0");
});

test("needs-login: asks for mcp_login, with Retry", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: needsLogin(SERVER),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-login");
  await expect(state).toContainText(`mcp_login ${SERVER}`);
  await expect(state.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("needs-approval: an unapproved command server asks for mcp_approve", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: needsApproval(SERVER),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-approval");
  await expect(state).toContainText(`mcp_approve ${SERVER}`);
});

test("not-granted: says where the tile must live and what it declares", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: failing("not-granted", "This page does not hold mcp:call:my-server."),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "not-granted");
  await expect(state).toContainText(`mcp:call:${SERVER}`);
});

test("tool-refused: shows the hub's reason", async ({ mountPane }) => {
  const reason = "A page in team content calls only the tools read_tools lists; add list_items.";
  const pane = await mount(mountPane, {
    [SERVER]: server({
      list_items: [{ results: [{ status: "error", error: "tool-refused", message: reason }] }],
    }),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "tool-refused");
  await expect(state).toContainText(reason);
});

test("error: a timeout shows why with Retry, and Retry loads", async ({ mountPane }) => {
  const timeout = {
    status: "error",
    error: "timeout",
    message: "The server did not answer in time.",
  };
  const pane = await mount(mountPane, {
    [SERVER]: server({ list_items: [{ results: [timeout, structured(ITEMS)] }] }),
  });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "error");
  await expect(state).toContainText("did not answer in time");
  await state.getByRole("button", { name: "Retry" }).click();
  await expect(pane.frame.locator("#rows tr")).toHaveCount(2);
});

test("error: a tool's own failure shows its first line", async ({ mountPane }) => {
  const pane = await mount(mountPane, {
    [SERVER]: server({
      list_items: [
        {
          results: [{ content: [{ type: "text", text: "\nRate limited.\nmore" }], isError: true }],
        },
      ],
    }),
  });
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "error");
  await expect(pane.frame.locator("#state")).toContainText("Rate limited.");
});

test("not set up, and no list tool to pick, each say what to do", async ({ mountPane }) => {
  const unknown = await mount(mountPane, {});
  await expect(unknown.frame.locator("#state")).toHaveAttribute("data-state", "not-set-up");
  await expect(unknown.frame.locator("#state")).toContainText("config/mcp-servers.yml");

  const pick = await mount(mountPane, { [SERVER]: server({}, OTHERS) });
  const state = pick.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "pick-tool");
  await expect(state.locator("li")).toHaveText(["get_item"]);
  expect(await mcpCalls(pick)).toEqual([]);
});

test("the tile holds no token and never writes server text as HTML", async ({ mountPane }) => {
  // The tile names a password field to hide it, so only an assignment counts.
  const source = expectNoTokenIn(
    PANE,
    /authorization|bearer|access_token|api[_-]?key|password\s*[:=]/i,
  );
  expect(source).not.toMatch(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/);
  const pane = await mount(mountPane, {
    [SERVER]: server({ list_items: [{ results: [structured(ITEMS)] }] }),
  });
  await expect(pane.frame.locator("#rows tr")).toHaveCount(2);
  const sent = JSON.stringify(await mcpCalls(pane));
  expect(sent).not.toMatch(/token|authorization|bearer/i);
});
