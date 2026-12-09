// SPDX-License-Identifier: MIT
// The Inbox live example tile, against a fake mcp-gmail-inbox records feed: the first snapshot,
// live deltas that add, mark read and remove rows, the sync-status states, and the setup states.
import { readFileSync } from "node:fs";
import { expect, test, type MountedPane, type PaneFixtures } from "./harness";

const PANE = "codesense-docs/getting-started/content/examples/dashboards/inbox-live.html";
const COLLECTION = "mcp-gmail-inbox";

type Fields = Record<string, unknown>;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const message = (id: string, from: string, subject: string, minutes: number, unread = true) => ({
  id,
  fields: {
    title: subject,
    threadId: `t-${id}`,
    from,
    subject,
    date: ago(minutes),
    unread,
    labels: ["INBOX", ...(unread ? ["UNREAD"] : [])],
  } as Fields,
});
const status = (fields: Fields = {}) => ({
  id: "sync-status",
  fields: {
    kind: "status",
    state: "ok",
    message: "",
    lastSyncAt: ago(0.2),
    unreadCount: 2,
    ...fields,
  } as Fields,
});
const INBOX = [
  status(),
  message("m1", "Ada Lovelace <ada@example.com>", "Engine notes", 5),
  message("m2", "grace@example.com", "Compiler review", 180),
  message("m3", "Alan <alan@example.com>", "Tea later?", 60 * 30, false),
];

const mount = (
  mountPane: (path: string, fixtures?: PaneFixtures) => Promise<MountedPane>,
  records?: Array<{ id: string; fields: Fields }>,
  fixtures: PaneFixtures = {},
) =>
  mountPane(PANE, {
    theme: { scheme: "light" },
    // No records: no schema declares the collection.
    ...(records
      ? { recordCollections: [{ name: COLLECTION, records }] }
      : { undeclaredCollections: [COLLECTION] }),
    ...fixtures,
  });

test("data: the newest messages, the unread count and Live", async ({ mountPane }) => {
  const { frame } = await mount(mountPane, INBOX);
  const rows = frame.locator("#list li");
  await expect(rows).toHaveCount(3);
  await expect(frame.locator("#unread")).toHaveText("2unread");
  await expect(rows.locator(".subject")).toHaveText([
    "Engine notes",
    "Compiler review",
    "Tea later?",
  ]);
  await expect(rows.locator(".from")).toHaveText(["Ada Lovelace", "grace@example.com", "Alan"]);
  await expect(rows.nth(0).locator(".when")).toHaveText(/^[56]m$/);
  await expect(rows.nth(1).locator(".when")).toHaveText("3h");
  await expect(rows.nth(0)).toHaveClass(/\bunread\b/);
  await expect(rows.nth(2)).not.toHaveClass(/\bunread\b/);
  await expect(rows.nth(0)).not.toHaveClass(/arrived/);
  await expect(frame.locator("#live")).toHaveAttribute("data-live", "live");
  await expect(frame.locator("#live")).toHaveText(/^Live · synced/);
  await expect(frame.locator("#state")).toHaveAttribute("data-state", "data");
});

test("a live delta adds the new message on top, highlighted, and bumps the count", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, INBOX);
  const { frame } = pane;
  const rows = frame.locator("#list li");
  await expect(rows).toHaveCount(3);
  const first = await rows.nth(0).elementHandle();

  await pane.setRecord(COLLECTION, "m4", message("m4", "Linus <l@example.com>", "Patch", 0).fields);
  await pane.setRecord(COLLECTION, "sync-status", status({ unreadCount: 3 }).fields);
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0).locator(".subject")).toHaveText("Patch");
  await expect(rows.nth(0).locator(".when")).toHaveText("now");
  await expect(rows.nth(0)).toHaveClass(/arrived/);
  await expect(frame.locator("#unread")).toHaveText("3unread");
  // The rows already shown are kept, not rebuilt.
  expect(await rows.nth(1).evaluate((node, old) => node === old, first)).toBe(true);
});

test("a delta marks a message read, and a removed message leaves", async ({ mountPane }) => {
  const pane = await mount(mountPane, INBOX);
  const { frame } = pane;
  const rows = frame.locator("#list li");
  await expect(rows.nth(0)).toHaveClass(/\bunread\b/);

  await pane.setRecord(COLLECTION, "m1", { unread: false, labels: ["INBOX"] });
  await pane.setRecord(COLLECTION, "sync-status", { unreadCount: 1 });
  await expect(rows.nth(0)).not.toHaveClass(/\bunread\b/);
  await expect(rows.nth(0).locator(".subject")).toHaveText("Engine notes");
  await expect(frame.locator("#unread")).toHaveText("1unread");

  await pane.removeRecord(COLLECTION, "m2");
  await expect(rows.locator(".subject")).toHaveText(["Engine notes", "Tea later?"]);
});

test("without a status record the count comes from the unread rows", async ({ mountPane }) => {
  const pane = await mount(mountPane, INBOX.slice(1));
  await expect(pane.frame.locator("#unread")).toHaveText("2unread");
  await pane.setRecord(COLLECTION, "m2", { unread: false });
  await expect(pane.frame.locator("#unread")).toHaveText("1unread");
});

test("the list stops at 25 rows, newest first", async ({ mountPane }) => {
  const many = Array.from({ length: 30 }, (_, i) =>
    message(`n${i}`, "x@example.com", `Subject ${i}`, i + 1),
  );
  const { frame } = await mount(mountPane, [status({ unreadCount: 30 }), ...many]);
  await expect(frame.locator("#list li")).toHaveCount(25);
  await expect(frame.locator("#list li").first().locator(".subject")).toHaveText("Subject 0");
  await expect(frame.locator("#list li").last().locator(".subject")).toHaveText("Subject 24");
});

test("empty: no messages and no status says so", async ({ mountPane }) => {
  const pane = await mount(mountPane, []);
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "empty");
  await expect(pane.frame.locator("#state")).toHaveText("No messages in the inbox.");
  await pane.setRecord(COLLECTION, "m1", INBOX[1].fields);
  await expect(pane.frame.locator("#list li")).toHaveCount(1);
  await expect(pane.frame.locator("#state")).not.toHaveAttribute("data-state", "empty");
});

test("empty: a healthy sync of an empty inbox says so, and stays Live", async ({ mountPane }) => {
  const pane = await mount(mountPane, [status({ unreadCount: 0 })]);
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "empty");
  await expect(pane.frame.locator("#state")).toHaveText("No messages in the inbox.");
  await expect(pane.frame.locator("#live")).toHaveAttribute("data-live", "live");
  await expect(pane.frame.locator("#unread")).toHaveText("0unread");
  await pane.setRecord(COLLECTION, "m1", INBOX[1].fields);
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "data");
});

test("not set up: a missing collection says to open the sync tile", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "not-set-up");
  await expect(state).toContainText("Open the Gmail sync tile");
  await expect(state.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("not granted: a frame without records:read:own says what it needs", async ({ mountPane }) => {
  const pane = await mount(mountPane, [], { effectiveGrant: ["sessions:read"] });
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "not-granted");
  await expect(state).toContainText("records:read:own");
});

for (const [kind, words] of [
  ["needs-login", "mcp_login google-workspace"],
  ["needs-approval", "mcp_approve google-workspace"],
] as const) {
  test(`${kind}: the sync status asks for it`, async ({ mountPane }) => {
    const pane = await mount(mountPane, [status({ state: kind }), ...INBOX.slice(1)]);
    const state = pane.frame.locator("#state");
    await expect(state).toHaveAttribute("data-state", kind);
    await expect(state).toContainText(words);
    // The last synced messages stay listed.
    await expect(pane.frame.locator("#list li")).toHaveCount(3);
  });
}

test("needs-setup: the sync's own message says what to set up", async ({ mountPane }) => {
  const pane = await mount(mountPane, [
    status({ state: "needs-setup", message: "Set USER_EMAIL at the top of the sync tile." }),
  ]);
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-setup");
  await expect(state).toContainText("Set up the Gmail sync tile");
  await expect(state).toContainText("Set USER_EMAIL at the top of the sync tile.");
});

test("a capped unread count shows a plus", async ({ mountPane }) => {
  const pane = await mount(mountPane, [
    status({ unreadCount: 100, unreadCapped: true }),
    ...INBOX.slice(1),
  ]);
  await expect(pane.frame.locator("#unread")).toHaveText("100+unread");
  await pane.setRecord(COLLECTION, "sync-status", { unreadCount: 99, unreadCapped: false });
  await expect(pane.frame.locator("#unread")).toHaveText("99unread");
});

test("error: the sync's message shows, and clears when the sync recovers", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, [
    status({ state: "error", message: "Gmail did not answer in time." }),
    ...INBOX.slice(1),
  ]);
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "error");
  await expect(state).toContainText("Gmail did not answer in time.");
  await pane.setRecord(COLLECTION, "sync-status", { state: "ok", message: "" });
  await expect(state).toHaveAttribute("data-state", "data");
  await expect(state).toBeEmpty();
});

test("a stale healthy sync is Paused, and a fresh one is Live again", async ({ mountPane }) => {
  const pane = await mount(mountPane, [status({ lastSyncAt: ago(10) }), ...INBOX.slice(1)]);
  const live = pane.frame.locator("#live");
  await expect(live).toHaveAttribute("data-live", "paused");
  await expect(live).toHaveText("Paused: the sync tile is closed");
  await pane.setRecord(COLLECTION, "sync-status", { lastSyncAt: ago(0) });
  await expect(live).toHaveAttribute("data-live", "live");
});

test("a sync that is open but failing says so, not that its tile is closed", async ({
  mountPane,
}) => {
  // The last good sync was long ago: the sync tile is open, but every check fails.
  const pane = await mount(mountPane, [
    status({ state: "needs-login", lastSyncAt: ago(30) }),
    ...INBOX.slice(1),
  ]);
  const live = pane.frame.locator("#live");
  await expect(live).toHaveAttribute("data-live", "stopped");
  await expect(live).toHaveText("Sync stopped: needs a login");
  await expect(pane.frame.locator("#state")).toHaveAttribute("data-state", "needs-login");
  await pane.setRecord(COLLECTION, "sync-status", {
    state: "error",
    message: "The server failed.",
  });
  await expect(live).toHaveText("Sync failing: it retries on its own");
  await pane.setRecord(COLLECTION, "sync-status", { state: "ok", lastSyncAt: ago(0) });
  await expect(live).toHaveAttribute("data-live", "live");
});

test("the tile subscribes only, writes text only, and declares records:read:own", async ({
  mountPane,
}) => {
  const source = readFileSync(PANE, "utf8");
  expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  expect(source).not.toMatch(/authorization|bearer|access_token|api[_-]?key|password/i);
  expect(source).toContain('<meta name="codesense:capabilities" content="records:read:own" />');
  const pane = await mount(mountPane, INBOX);
  await expect(pane.frame.locator("#list li")).toHaveCount(3);
  await pane.setRecord(COLLECTION, "m4", message("m4", "a@example.com", "New", 0).fields);
  await expect(pane.frame.locator("#list li")).toHaveCount(4);
  const verbs = await pane.page.evaluate(() =>
    (window as any).calls
      .filter((c: [string, any]) => c[0] === "records_call" && c[1].frameId?.includes("inbox-live"))
      .map((c: [string, any]) => c[1].operation),
  );
  expect(verbs).toEqual([]);
});
