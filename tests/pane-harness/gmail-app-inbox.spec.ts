// SPDX-License-Identifier: MIT
// The example Gmail app's inbox tile, against its own synthetic fixtures: important mail first,
// threads with text-only bodies, the views it publishes for tile_read, search and refresh, the
// state line, the keyboard at 360 px, and the two view actions agents drive it with.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

import { expect, test, type MountedPane, type PaneFixtures } from "./harness";
import { expectNoTokenIn } from "./mcp-fixtures";

const PACKAGE = "codesense-docs/getting-started/content/examples/apps/gmail";
const PANE = `${PACKAGE}/tiles/inbox.html`;
const MANIFEST = parse(readFileSync(`${PACKAGE}/app.yaml`, "utf8"));
const READ_TOOLS: string[] = MANIFEST.read_tools;

type Rule = { when?: Record<string, unknown>; results: unknown[] };
type AppReads = Record<string, Rule[]>;
/** The package's fixtures as the harness's appReads: one file per tool. */
const FIXTURES: AppReads = Object.fromEntries(
  readdirSync(join(PACKAGE, "fixtures")).map((file) => [
    file.replace(/\.json$/, ""),
    JSON.parse(readFileSync(join(PACKAGE, "fixtures", file), "utf8")),
  ]),
);
/** Every read answers with the engine's typed error `error`. */
const failing = (error: string): AppReads =>
  Object.fromEntries(
    READ_TOOLS.map((tool) => [
      tool,
      [
        {
          results: [{ status: "error", error, message: "engine text", server: "google-workspace" }],
        },
      ],
    ]),
  );
const EMPTY: AppReads = {
  ...FIXTURES,
  search_gmail_messages: [
    {
      results: [
        {
          content: [{ type: "text", text: "No messages found for query: 'in:inbox'" }],
          isError: false,
        },
      ],
    },
  ],
};

const mount = (
  mountPane: (path: string, fixtures?: PaneFixtures) => Promise<MountedPane>,
  appReads: AppReads = FIXTURES,
  fixtures: PaneFixtures = {},
) =>
  mountPane(PANE, {
    theme: { scheme: "light" },
    width: 1100,
    height: 720,
    appReads,
    ...fixtures,
  } as PaneFixtures);

type Call = [string, any];
const calls = (pane: MountedPane) =>
  pane.page.evaluate(() => (window as any).calls as Call[]) as Promise<Call[]>;
const reads = async (pane: MountedPane) =>
  (await calls(pane))
    .filter((c) => c[0] === "app_read")
    .map((c) => ({ tool: c[1].tool, args: c[1].args }));
/** The last view the tile published for `collection`. */
const lastView = async (pane: MountedPane, collection: string) =>
  (await calls(pane))
    .filter((c) => c[0] === "app_view" && c[1].view?.collection === collection)
    .map((c) => c[1].view)
    .pop();
const listIds = (pane: MountedPane) =>
  pane.frame
    .locator("#list li[role=option]")
    .evaluateAll((lis) => lis.map((li) => (li as HTMLElement).dataset.id));

test("important threads come first with why chips; Everything is newest first; reads only", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  const rows = frame.locator("#list li[role=option]");
  await expect(rows.first()).toBeVisible({ timeout: 1_000 });
  await expect(rows).toHaveCount(15);
  const important = ["t01", "t03", "t05", "t06", "t09", "t12", "t13", "t15"];
  expect((await listIds(pane)).slice(0, important.length).sort()).toEqual(important);
  await expect(frame.locator("#list li[data-id=t03] .chip.why")).toHaveText("starred");
  await expect(frame.locator("#list li[data-id=t05] .chip.why")).toHaveText("Gmail: important");
  await expect(frame.locator("#list li[data-id=t01] .chip.why")).toHaveText("unread, to you");
  // A list or no-reply sender is never important for being unread.
  await expect(frame.locator("#list li[data-id=t02] .chip.why")).toHaveCount(0);
  await expect(frame.locator("#list li[data-id=t04] .chip.why")).toHaveCount(0);

  await frame.getByRole("tab", { name: "Everything" }).click();
  const view = await lastView(pane, "gmail-threads");
  const dates = view.rows.map((r: { date: string }) => Date.parse(r.date));
  expect(dates).toEqual([...dates].sort((a, b) => b - a));

  const all = await calls(pane);
  expect(all.some((c) => c[0] === "mcp_call" || c[0] === "mcp_tools")).toBe(false);
  for (const read of await reads(pane)) expect(READ_TOOLS).toContain(read.tool);
});

test("a thread shows its messages oldest first, bodies as text, attachments by name", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t12]").click();
  const msgs = frame.locator("#thread .msg");
  await expect(msgs).toHaveCount(3);
  await expect(frame.locator("#thread .att li")).toHaveText([
    /beach\.jpg \(2\.2 MB\)/,
    /hills\.jpg \(1\.8 MB\)/,
  ]);
  await expect(frame.locator("#detail")).toContainText("t12");

  // An HTML-only body shows as text; its markup and script never reach the page.
  await frame.locator("#list li[data-id=t04]").click();
  await expect(frame.locator("#thread .body").first()).toHaveText(
    /Your invoice for December is ready\.\s+Total due: 42\.00/,
  );
  await expect(frame.locator("#thread .body").first()).not.toContainText("<b>");
  await expect(frame.locator("#thread .body").first()).not.toContainText("track()");

  // A plain body that holds a script tag renders it as literal text.
  await frame.locator("#list li[data-id=t06]").click();
  await expect(frame.locator("#thread .body").first()).toContainText(
    "<script>alert('boo')</script>",
  );
  expect(await frame.locator("#thread script").count()).toBe(0);
});

test("messages in a thread are ordered by date, oldest first", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  await pane.frame.locator("#list li[data-id=t05]").click();
  const msgs = pane.frame.locator("#thread .msg");
  await expect(msgs).toHaveCount(4);
  const view = await lastView(pane, "gmail-messages");
  const shown = await msgs.evaluateAll((nodes) => nodes.map((n) => (n as HTMLElement).dataset.id));
  const byId = new Map(
    view.rows.map((r: { id: string; date: string }) => [r.id, Date.parse(r.date)]),
  );
  const dates = shown.map((id) => byId.get(id) as number);
  expect(dates).toEqual([...dates].sort((a, b) => a - b));
});

test("the published views hold exactly what the tile shows", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t01]").click();
  await expect(frame.locator("#thread .msg")).toHaveCount(3);

  const threads = await lastView(pane, "gmail-threads");
  const dom = await frame.locator("#list li[role=option]").evaluateAll((lis) =>
    lis.map((li) => ({
      id: (li as HTMLElement).dataset.id,
      subject: li.querySelector(".subject")!.textContent,
      why: li.querySelector(".chip.why")?.textContent ?? "",
    })),
  );
  expect(threads.rows.map((r: any) => ({ id: r.id, subject: r.subject, why: r.why }))).toEqual(dom);
  expect(threads.selected).toBe("t01");
  expect(threads.query).toEqual({ query: "", label: "inbox", tab: "important" });

  const messages = await lastView(pane, "gmail-messages");
  const shown = await frame.locator("#thread .msg").evaluateAll((nodes) =>
    nodes.map((n) => ({
      id: (n as HTMLElement).dataset.id,
      body: n.querySelector(".body")!.textContent,
    })),
  );
  for (const msg of shown)
    expect(messages.rows.find((r: any) => r.id === msg.id)?.body).toBe(msg.body);
  expect(messages.selected).toBe(messages.state.selection.message);
  for (const row of messages.rows) {
    expect(Object.keys(row).sort()).toEqual(
      [
        "attachments",
        "body",
        "cc",
        "date",
        "from",
        "id",
        "labels",
        "subject",
        "threadId",
        "to",
      ].sort(),
    );
    for (const a of row.attachments) expect(a).toMatch(/^[^|]+\|[^|]+\|\d+$/);
  }
});

test("Refresh shows new mail; search runs one Gmail query after typing stops; clearing restores the list", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  const rows = frame.locator("#list li[role=option]");
  await expect(rows).toHaveCount(15);
  await frame.locator("#refresh").click();
  await expect(frame.locator("#list li[data-id=t16]")).toBeVisible();
  await expect(rows).toHaveCount(16);

  const searches = async () =>
    (await reads(pane)).filter((r) => r.tool === "search_gmail_messages");
  const before = (await searches()).length;
  await frame.locator("#q").pressSequentially("from:grace@example.com", { delay: 20 });
  await expect.poll(async () => (await searches()).length).toBe(before + 1);
  expect((await searches()).pop()!.args.query).toBe("in:inbox from:grace@example.com");
  await expect(rows).toHaveCount(1);
  await expect(frame.locator("#list li[data-id=t03]")).toBeVisible();

  await frame.locator("#q").fill("");
  await expect(rows).toHaveCount(16);
});

for (const [kind, words] of [
  ["needs-login", "mcp_login google-workspace"],
  ["tool-refused", "read_tools"],
  ["timeout", "did not answer in time"],
] as const) {
  test(`state line: ${kind} says what to do and holds no mail`, async ({ mountPane }) => {
    const pane = await mount(mountPane, failing(kind));
    const state = pane.frame.locator("#state");
    await expect(state).toHaveAttribute("data-state", kind);
    await expect(state).toContainText(words);
    await expect(state).not.toContainText("@");
  });
}

test("state line: a server that needs the address asks for USER_EMAIL", async ({ mountPane }) => {
  const reads = Object.fromEntries(
    READ_TOOLS.map((tool) => [
      tool,
      [{ results: [{ status: "error", error: "upstream", message: "missing user_google_email" }] }],
    ]),
  );
  const pane = await mount(mountPane, reads);
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-email");
  await expect(state).toContainText("USER_EMAIL");
});

test("state line: an empty inbox says so", async ({ mountPane }) => {
  const pane = await mount(mountPane, EMPTY);
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "empty");
  await expect(pane.frame.locator("#list li")).toHaveCount(0);
});

test("the keyboard opens and closes threads at 360 px", async ({ mountPane }) => {
  const pane = await mount(mountPane, FIXTURES, { width: 360, height: 640 });
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  await frame.locator("h1").click();
  await frame.locator("body").press("j");
  const first = frame.locator("#list li[role=option]").first();
  await expect(first).toBeFocused();
  await frame.locator("body").press("j");
  const second = frame.locator("#list li[role=option]").nth(1);
  await expect(second).toBeFocused();
  await second.press("Enter");
  await expect(frame.locator("#thread .msg").first()).toBeVisible();
  await expect(frame.locator("#listPane")).toBeHidden();
  await frame.locator("body").press("Escape");
  await expect(frame.locator("#listPane")).toBeVisible();
  await expect(second).toBeFocused();
  await frame.locator("body").press("/");
  await expect(frame.locator("#q")).toBeFocused();
});

test("agents drive the tile with gmail.open and gmail.filter", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);

  expect(await (pane as any).act("gmail.open", { messageId: "m20" })).toEqual({ ok: true });
  const highlighted = frame.locator("#thread .msg.hl");
  await expect(highlighted).toHaveAttribute("data-id", "m20");
  expect((await lastView(pane, "gmail-messages")).selected).toBe("m20");

  expect(
    await (pane as any).act("gmail.filter", { query: "has:attachment", label: "inbox" }),
  ).toEqual({ ok: true });
  const search = (await reads(pane)).filter((r) => r.tool === "search_gmail_messages").pop()!;
  expect(search.args.query).toBe("in:inbox has:attachment");
  await expect(frame.locator("#q")).toHaveValue("has:attachment");
  const view = await lastView(pane, "gmail-threads");
  expect(view.state.filter).toEqual({ query: "has:attachment", label: "inbox", tab: "important" });
  expect(view.rows.map((r: { id: string }) => r.id)).toEqual(await listIds(pane));

  const refused = await (pane as any).act("gmail.archive", {});
  expect(refused.ok).toBe(false);
  expect(String(refused.error)).toMatch(/does not handle/);
});

test("the package: read-only tile, text only, actions and how_to an agent can learn from", async () => {
  const source = expectNoTokenIn(PANE);
  expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|mcp\.call/);
  expect(source).toContain('<meta name="codesense:capabilities" content="apps:tile" />');

  expect(MANIFEST.app).toBe("gmail");
  expect(MANIFEST.connector).toBeUndefined();
  for (const name of ["gmail-threads", "gmail-messages"]) {
    expect(MANIFEST.collections[name].mode).toBe("live");
    expect(MANIFEST.collections[name].cache).toBe("files");
  }
  const [tile] = MANIFEST.tiles;
  expect(tile.file).toBe("tiles/inbox.html");
  expect(Object.keys(tile.actions).sort()).toEqual(["gmail.filter", "gmail.open"]);
  for (const action of Object.values(tile.actions) as { description: string }[])
    expect(action.description).toBeTruthy();
  expect(MANIFEST.how_to).toContain("cache.noindex/gmail/gmail-messages/");
  expect(MANIFEST.how_to).toContain("tile_act gmail.open");
  expect(MANIFEST.how_to).toContain("tile_read");
  // Fixtures are invented: every address is at example.com.
  const fixtures = JSON.stringify(FIXTURES);
  for (const address of fixtures.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g) ?? [])
    expect(address).toMatch(/@([a-z]+\.)*example\.com$/);
});
