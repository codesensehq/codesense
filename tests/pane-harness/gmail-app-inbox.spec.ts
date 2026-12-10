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
  readdirSync(join(PACKAGE, "fixtures"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => [
      file.replace(/\.json$/, ""),
      JSON.parse(readFileSync(join(PACKAGE, "fixtures", file), "utf8")),
    ]),
);
/** The package's verb answers as the harness's appCalls: one file per verb. */
const CALLS: AppReads = Object.fromEntries(
  readdirSync(join(PACKAGE, "fixtures", "verbs")).map((file) => [
    file.replace(/\.json$/, ""),
    JSON.parse(readFileSync(join(PACKAGE, "fixtures", "verbs", file), "utf8")),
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
    appCalls: CALLS,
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

  // An HTML email shows as its sender made it, in a sandboxed frame where its script never runs.
  await frame.locator("#list li[data-id=t04]").click();
  const mail = frame.locator("#thread iframe.mail").first();
  await expect(mail).toBeVisible();
  expect(await mail.getAttribute("sandbox")).not.toContain("allow-scripts");
  const inside = frame.frameLocator("#thread iframe.mail").first();
  await expect(inside.locator("b")).toHaveText("invoice");
  await expect(inside.locator("body")).toContainText("Total due: 42.00");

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

test("state line: a server that needs the address asks for userEmail", async ({ mountPane }) => {
  const reads = Object.fromEntries(
    READ_TOOLS.map((tool) => [
      tool,
      [{ results: [{ status: "error", error: "upstream", message: "missing user_google_email" }] }],
    ]),
  );
  const pane = await mount(mountPane, reads);
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-email");
  await expect(state).toContainText("userEmail");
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

  expect(await pane.act("gmail.open", { messageId: "m20" })).toEqual({ ok: true });
  const highlighted = frame.locator("#thread .msg.hl");
  await expect(highlighted).toHaveAttribute("data-id", "m20");
  expect((await lastView(pane, "gmail-messages")).selected).toBe("m20");

  expect(await pane.act("gmail.filter", { query: "has:attachment", label: "inbox" })).toEqual({
    ok: true,
  });
  const search = (await reads(pane)).filter((r) => r.tool === "search_gmail_messages").pop()!;
  expect(search.args.query).toBe("in:inbox has:attachment");
  await expect(frame.locator("#q")).toHaveValue("has:attachment");
  const view = await lastView(pane, "gmail-threads");
  expect(view.state.filter).toEqual({ query: "has:attachment", label: "inbox", tab: "important" });
  expect(view.rows.map((r: { id: string }) => r.id)).toEqual(await listIds(pane));

  const refused = await pane.act("gmail.archive", {});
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
  expect(Object.keys(tile.actions).sort()).toEqual([
    "gmail.filter",
    "gmail.open",
    "gmail.showDraft",
  ]);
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

// ---- Draft first, then send ----
/** The verb calls the tile made, in order, with their args. */
const allVerbCalls = async (pane: MountedPane) =>
  (await calls(pane))
    .filter((c) => c[0] === "app_call")
    .map((c) => ({ verb: c[1].verb, args: c[1].args }));
/** The draft and send calls, without the read-state calls an open makes. */
const verbCalls = async (pane: MountedPane) =>
  (await allVerbCalls(pane)).filter((c) => !/^gmail\.mark(Read|Unread)$/.test(c.verb));
const compose = (pane: MountedPane) => pane.frame.locator("#compose");

test("a reply is saved as a real draft, and Send sends that draft id and nothing else", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t01]").click();
  await frame.getByRole("button", { name: "Reply" }).click();
  await expect(compose(pane)).toBeVisible();
  await expect(frame.locator("#cTo")).toHaveValue("Ada Example <ada@example.com>");
  await expect(frame.locator("#cSubject")).toHaveValue(/^Re: /);
  await frame.locator("#cBody").fill("Thanks, signed copy attached tomorrow.");
  await frame.getByRole("button", { name: "Save draft" }).click();
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "saved");
  expect((await verbCalls(pane))[0]).toEqual({
    verb: "gmail.draft",
    args: {
      action: "create",
      to: "Ada Example <ada@example.com>",
      subject: await frame.locator("#cSubject").inputValue(),
      body: "Thanks, signed copy attached tomorrow.",
      thread_id: "t01",
    },
  });

  // The person edits the saved draft, then sends: the edit is saved first, then the draft is sent.
  await frame.locator("#cBody").fill("Thanks, signed copy attached tonight.");
  await frame.getByRole("button", { name: "Send" }).click();
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "sent");
  const [, update, send] = await verbCalls(pane);
  expect(update.verb).toBe("gmail.draft");
  expect(update.args).toMatchObject({
    action: "update",
    draft_id: "r-101",
    body: "Thanks, signed copy attached tonight.",
  });
  expect(send).toEqual({ verb: "gmail.send", args: { draftId: "r-101" } });
  await expect(frame.locator("#cBody")).toBeDisabled();
  const view = await lastView(pane, "gmail-threads");
  expect(view.state.compose).toMatchObject({
    draftId: "r-101",
    status: "sent",
    body: "Thanks, signed copy attached tonight.",
  });
});

test("an agent's draft shows in the tile, each version as it arrives, before it is marked sent", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  const draft = {
    draftId: "r-201",
    threadId: "t05",
    to: "Alan Fixture <alan@example.com>",
    subject: "Re: Quick question about the export",
  };
  expect(await pane.act("gmail.showDraft", { ...draft, body: "Yes." })).toEqual({ ok: true });
  await expect(frame.locator("#cBody")).toHaveValue("Yes.");
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "agent");
  expect((await lastView(pane, "gmail-threads")).state.compose).toMatchObject({
    draftId: "r-201",
    body: "Yes.",
    by: "agent",
  });

  expect(
    await pane.act("gmail.showDraft", { ...draft, body: "Yes, the export runs at noon." }),
  ).toEqual({ ok: true });
  await expect(frame.locator("#cBody")).toHaveValue("Yes, the export runs at noon.");
  expect((await lastView(pane, "gmail-threads")).state.compose.body).toBe(
    "Yes, the export runs at noon.",
  );

  // Only the draft on screen can be marked sent; the tile itself sent nothing.
  const other = await pane.act("gmail.showDraft", { draftId: "r-999", sent: true });
  expect(other.ok).toBe(false);
  expect(await pane.act("gmail.showDraft", { draftId: "r-201", sent: true })).toEqual({ ok: true });
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "sent");
  expect(await verbCalls(pane)).toEqual([]);
});

test("a send Gmail refuses keeps the draft and says so", async ({ mountPane }) => {
  const pane = await mount(mountPane, FIXTURES, {
    appCalls: {
      ...CALLS,
      "gmail.send": [{ results: [{ status: "error", error: "upstream", message: "x" }] }],
    },
  } as PaneFixtures);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t01]").click();
  await frame.getByRole("button", { name: "Reply" }).click();
  await frame.locator("#cBody").fill("Draft body.");
  await frame.getByRole("button", { name: "Send" }).click();
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "failed");
  await expect(frame.locator("#cBody")).toBeEnabled();
  await expect(frame.locator("#cBody")).toHaveValue("Draft body.");
});

test("the manifest: gmail.send maps only the draft id, with no confirm or hold", async () => {
  const send = MANIFEST.verbs["gmail.send"];
  expect(send.tool).toBe("send_gmail_message");
  expect(send.args).toEqual({ draftId: "text" });
  expect(send.map).toEqual({ draft_id: "$args.draftId" });
  expect(send.confirm).toBeUndefined();
  expect(send.hold).toBeUndefined();
  expect(MANIFEST.verbs["gmail.draft"].tool).toBe("draft_gmail_message");
  expect(Object.keys(MANIFEST.tiles[0].actions)).toContain("gmail.showDraft");
  expect(MANIFEST.how_to).toContain(
    "Draft first, show it, ask the user in chat before gmail.send unless they already told you to send.",
  );
});

// ---- Instance settings ----
const SETTINGS = MANIFEST.tiles[0].settings as Record<string, { default: unknown }>;
const DEFAULTS = Object.fromEntries(
  Object.entries(SETTINGS).map(([key, def]) => [key, def.default]),
);
const withSettings = (saved: Record<string, unknown>) =>
  ({ appSettings: saved, appSettingsDefaults: DEFAULTS }) as PaneFixtures;
const savedPatches = async (pane: MountedPane) =>
  (await calls(pane)).filter((c) => c[0] === "app_set_settings").map((c) => c[1].patch);

test("settings: focus senders and labels make threads important, with their reason", async ({
  mountPane,
}) => {
  const pane = await mount(
    mountPane,
    FIXTURES,
    withSettings({ focusSenders: ["mary@example.com"], focusLabels: ["category_forums"] }),
  );
  const { frame } = pane;
  await expect(frame.locator("#list li[data-id=t07] .chip.why")).toHaveText("focus sender");
  await expect(frame.locator("#list li[data-id=t11] .chip.why")).toHaveText(
    "label: category_forums",
  );
  // A domain matches every address at it.
  await pane.setSettings({ focusSenders: ["updates.example.com"] });
  await expect(frame.locator("#list li[data-id=t02] .chip.why")).toHaveText("focus sender");
  await expect(frame.locator("#list li[data-id=t07] .chip.why")).toHaveCount(0);
});

test("settings: the filter and sort come from settings, and the person's changes are saved", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, FIXTURES, withSettings({ filter: "sent", sort: "newest" }));
  const { frame } = pane;
  await expect(frame.getByRole("tab", { name: "Everything" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.locator("#label")).toHaveValue("sent");
  await expect
    .poll(
      async () =>
        (await reads(pane)).find(
          (r) =>
            r.tool === "search_gmail_messages" &&
            !/is:(unread|starred|important)$/.test(r.args.query),
        )?.args.query,
    )
    .toBe("in:sent");

  await frame.getByRole("tab", { name: "Unread first" }).click();
  await frame.locator("#label").selectOption("inbox");
  await expect
    .poll(() => savedPatches(pane))
    .toEqual([{ sort: "unread-first" }, { filter: "inbox" }]);
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  const unread = await frame
    .locator("#list li[role=option]")
    .evaluateAll((lis) => lis.map((li) => li.classList.contains("unread")));
  expect(unread).toEqual([...unread].sort((a, b) => Number(b) - Number(a)));
});

test("settings: an agent's tile_settings change shows at once and in tile_read", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, FIXTURES, withSettings({}));
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  await expect(frame.getByRole("tab", { name: "Important" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await pane.setSettings({ sort: "unread-first" });
  await expect(frame.getByRole("tab", { name: "Unread first" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect
    .poll(async () => (await lastView(pane, "gmail-threads")).state.settings.sort)
    .toBe("unread-first");
  // Clearing a setting brings its default back.
  await pane.setSettings({ sort: null });
  await expect(frame.getByRole("tab", { name: "Important" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("the manifest declares the inbox tile's settings with defaults", async () => {
  expect(SETTINGS.filter).toMatchObject({
    type: "choice",
    allowedValues: ["inbox", "unread", "sent"],
    default: "inbox",
  });
  expect(SETTINGS.sort).toMatchObject({ type: "choice", default: "important-first" });
  expect(SETTINGS.focusSenders).toMatchObject({ type: "list", default: [] });
  expect(SETTINGS.focusLabels).toMatchObject({ type: "list", default: [] });
  expect(SETTINGS.userEmail).toMatchObject({ type: "text", default: "" });
  expect(MANIFEST.how_to).toContain("tile_settings");
});

// ---- The real server's thread answer ----
test("a thread in the real server's format shows every message with its body and attachments", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t12]").click();
  const msgs = frame.locator("#thread .msg");
  await expect(msgs).toHaveCount(3);
  await expect(frame.locator("#thread .thead")).toHaveText(/Photos from the trip/);
  for (const body of await frame.locator("#thread .msg .body").allTextContents())
    expect(body.trim().length).toBeGreaterThan(0);
  await expect(frame.locator("#thread .att li")).toHaveText([
    /beach\.jpg \(2\.2 MB\)/,
    /hills\.jpg \(1\.8 MB\)/,
  ]);
  // Messages the list already had keep their Gmail ids; the view publishes every one.
  const view = await lastView(pane, "gmail-messages");
  const shown = await msgs.evaluateAll((nodes) => nodes.map((n) => (n as HTMLElement).dataset.id));
  for (const id of shown) expect(view.rows.some((r: { id: string }) => r.id === id)).toBe(true);
  await expect(frame.getByText("Couldn't load the full thread")).toHaveCount(0);
});

for (const [name, answer] of [
  [
    "an empty thread answer",
    { content: [{ type: "text", text: "No messages found in thread 't01'." }], isError: false },
  ],
  ["a failed thread read", { status: "error", error: "upstream", message: "engine text" }],
] as const) {
  test(`${name} keeps what the list shows and says so, never a blank thread`, async ({
    mountPane,
  }) => {
    const pane = await mount(mountPane, {
      ...FIXTURES,
      get_gmail_thread_content: [{ results: [answer] }],
    });
    const { frame } = pane;
    await frame.locator("#list li[data-id=t01]").click();
    await expect(
      frame.getByText("Couldn't load the full thread. Showing what the list has."),
    ).toBeVisible();
    await expect(frame.locator("#thread .thead")).toHaveText(/Contract renewal/);
    await expect(frame.locator("#thread .thead")).not.toHaveText(/no subject/);
    await expect(frame.locator("#thread .msg").first()).toBeVisible();
    // The list holds headers only (bodies come with the thread), so the sender and date stay.
    await expect(
      frame.locator("#thread .msg .h b", { hasText: "Ada Example" }).first(),
    ).toBeVisible();
  });
}

// ---- Gmail quota ----
const batchReads = async (pane: MountedPane) =>
  (await reads(pane)).filter((r) => r.tool === "get_gmail_messages_content_batch");
const threadReads = async (pane: MountedPane) =>
  (await reads(pane)).filter((r) => r.tool === "get_gmail_thread_content");

test("quota: rows are read as metadata only, a thread once when opened, and Refresh reads only new rows", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  for (const read of await batchReads(pane)) expect(read.args.format).toBe("metadata");
  expect(await threadReads(pane)).toEqual([]);

  // Opening a thread reads it once; going back and opening it again costs nothing.
  await frame.locator("#list li[data-id=t01]").click();
  await expect(frame.locator("#thread .msg")).toHaveCount(3);
  await frame.locator("#list li[data-id=t03]").click();
  await expect(frame.locator("#thread .msg")).toHaveCount(3);
  await frame.locator("#list li[data-id=t01]").click();
  await expect(frame.locator("#thread .msg")).toHaveCount(3);
  expect((await threadReads(pane)).map((r) => r.args.thread_id)).toEqual(["t01", "t03"]);

  // Refresh brings one new message: only its headers are read.
  const before = (await batchReads(pane)).length;
  await frame.locator("#refresh").click();
  await expect(frame.locator("#list li[data-id=t16]")).toBeVisible();
  const after = (await batchReads(pane)).slice(before);
  expect(after.map((r) => r.args.message_ids)).toEqual([["m41"]]);
  expect(after[0].args.format).toBe("metadata");
});

test("quota: a rate-limit answer says Gmail is busy, keeps the rows and retries", async ({
  mountPane,
}) => {
  const limited = {
    status: "error",
    error: "upstream",
    message: "Rate limit exceeded: userRateLimitExceeded",
  };
  const pane = await mount(mountPane, {
    ...FIXTURES,
    search_gmail_messages: FIXTURES.search_gmail_messages.map((rule) =>
      rule.when?.query === "in:inbox" ? { ...rule, results: [rule.results[0], limited] } : rule,
    ),
  });
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  await frame.locator("#refresh").click();
  const state = frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "busy");
  await expect(state).toHaveText("Gmail is busy, retrying shortly.");
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
});

test("the thread keeps its way back at the top, and the opened message is an edge, not a fill", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, FIXTURES, { width: 360, height: 420 });
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  await frame.locator("h1").click();
  await frame.locator("#list li[data-id=t05]").click();
  await expect(frame.locator("#thread .msg")).toHaveCount(4);
  // Scrolled to the end of a long thread, the back control is still on screen.
  await frame.locator("#thread").evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
  await expect(frame.locator("#thread .back")).toBeInViewport();
  expect(
    await frame.locator("#thread .tbar").evaluate((bar) => getComputedStyle(bar).position),
  ).toBe("sticky");
  // The highlighted message keeps the normal background.
  expect(await pane.act("gmail.open", { messageId: "m05" })).toEqual({ ok: true });
  const hl = frame.locator("#thread .msg.hl");
  await expect(hl).toHaveCount(1);
  const [fill, page] = await hl.evaluate((m) => [
    getComputedStyle(m).backgroundColor,
    getComputedStyle(document.body).backgroundColor,
  ]);
  expect(["rgba(0, 0, 0, 0)", "transparent", page]).toContain(fill);
  // Esc goes back to the list.
  await hl.focus();
  await hl.press("Escape");
  await expect(frame.locator("#listPane")).toBeVisible();
});

// ---- HTML email ----
test("an HTML email renders in a sandboxed frame: no script runs, its text is kept for agents", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t04]").click();
  const inside = frame.frameLocator("#thread iframe.mail").first();
  await expect(inside.locator("p").first()).toContainText("Your invoice for December is ready.");
  // The email's script tag is present but never ran: it would have defined track's caller.
  expect(
    await frame
      .locator("#thread iframe.mail")
      .first()
      .evaluate((f: HTMLIFrameElement) => (f.contentWindow as any)?.track),
  ).toBeUndefined();
  // The frame sizes to its content.
  const height = await frame
    .locator("#thread iframe.mail")
    .first()
    .evaluate((f) => f.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(60);
  // Agents still get the text: the published message body is the email's text, not its markup.
  const view = await lastView(pane, "gmail-messages");
  const invoice = view.rows.find((r: { body: string }) => /invoice for December/.test(r.body));
  expect(invoice.body).not.toContain("<p>");
  expect(invoice.body).toContain("Total due: 42.00");
});

test("remote images show by default", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  await pane.frame.locator("#list li[data-id=t04]").click();
  await expect(pane.frame.locator("#thread iframe.mail")).toHaveCount(2);
  expect(await pane.frame.locator("#thread iframe.mail").first().getAttribute("srcdoc")).toContain(
    "img-src data: cid: https: http:",
  );
  await expect(pane.frame.getByRole("button", { name: "Show images" })).toHaveCount(0);
});

test("in ask mode each email has its own Show images, and allowing one leaves the others", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, FIXTURES, withSettings({ remoteImages: "ask" }));
  const { frame } = pane;
  await frame.locator("#list li[data-id=t04]").click();
  const mails = frame.locator("#thread iframe.mail");
  await expect(mails).toHaveCount(2);
  for (const doc of await mails.evaluateAll((fs) => fs.map((f) => f.getAttribute("srcdoc") ?? "")))
    expect(doc).toMatch(/img-src data: cid:;/);
  const buttons = frame.getByRole("button", { name: "Show images" });
  await expect(buttons).toHaveCount(2);
  await buttons.first().click();
  await expect(buttons).toHaveCount(1);
  const docs = await mails.evaluateAll((fs) => fs.map((f) => f.getAttribute("srcdoc") ?? ""));
  expect(docs.filter((d) => d.includes("img-src data: cid: https: http:"))).toHaveLength(1);
});

test("an email's links open outside, never in its frame, and it cannot move itself", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t04]").click();
  const srcdoc = (await frame.locator("#thread iframe.mail").first().getAttribute("srcdoc")) ?? "";
  // The page's own base and policy come before the email; the email cannot add its own base.
  expect(srcdoc.indexOf('<base target="_blank">')).toBeLessThan(srcdoc.indexOf("<html>"));
  expect(srcdoc.match(/<base\b/g)?.length).toBe(1);
  expect(srcdoc).toContain("frame-src 'none'");
  const inside = frame.frameLocator("#thread iframe.mail").first();
  const before = await frame
    .locator("#thread iframe.mail")
    .first()
    .evaluate((f: HTMLIFrameElement) => f.contentWindow?.location.href);
  await inside.getByRole("link", { name: "View invoice" }).click();
  await expect
    .poll(() =>
      frame
        .locator("#thread iframe.mail")
        .first()
        .evaluate((f: HTMLIFrameElement) => f.contentWindow?.location.href),
    )
    .toBe(before);
});

test("an agent's gmail.open shows the thread without taking the person's focus", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  await frame.locator("#q").focus();
  expect(await pane.act("gmail.open", { messageId: "m20" })).toEqual({ ok: true });
  await expect(frame.locator("#thread .msg.hl")).toHaveAttribute("data-id", "m20");
  await expect(frame.locator("#q")).toBeFocused();
});

// ---- Read state ----
const readCalls = async (pane: MountedPane) =>
  (await allVerbCalls(pane)).filter((c) => /^gmail\.mark(Read|Unread)$/.test(c.verb));

test("the person opening an unread thread marks it read, once", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  const row = frame.locator("#list li[data-id=t01]");
  await expect(row).toHaveClass(/\bunread\b/);
  await row.click();
  await expect(frame.locator("#thread .msg")).toHaveCount(3);
  await expect(row).not.toHaveClass(/\bunread\b/);
  expect(await readCalls(pane)).toEqual([{ verb: "gmail.markRead", args: { threadIds: ["t01"] } }]);
  // Read already: opening it again makes no call.
  await frame.locator("#list li[data-id=t03]").click();
  await row.click();
  await expect(frame.locator("#thread .thead")).toHaveText(/Contract renewal/);
  expect((await readCalls(pane)).filter((c) => c.args.threadIds[0] === "t01")).toHaveLength(1);
  const view = await lastView(pane, "gmail-threads");
  expect(view.rows.find((r: { id: string }) => r.id === "t01").unread).toBe(false);
});

test("an agent's gmail.open leaves mail unread unless it passes markRead", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  expect(await pane.act("gmail.open", { messageId: "m01" })).toEqual({ ok: true });
  await expect(frame.locator("#thread .msg.hl")).toBeVisible();
  expect(await readCalls(pane)).toEqual([]);
  await expect(frame.locator("#list li[data-id=t01]")).toHaveClass(/\bunread\b/);
  expect(await pane.act("gmail.open", { messageId: "m01", markRead: true })).toEqual({ ok: true });
  await expect(frame.locator("#list li[data-id=t01]")).not.toHaveClass(/\bunread\b/);
  expect(await readCalls(pane)).toEqual([{ verb: "gmail.markRead", args: { threadIds: ["t01"] } }]);
});

test("Mark unread puts the thread back to unread in Gmail and the list", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t01]").click();
  await expect(frame.locator("#list li[data-id=t01]")).not.toHaveClass(/\bunread\b/);
  await frame.getByRole("button", { name: "Mark unread" }).click();
  await expect(frame.locator("#list li[data-id=t01]")).toHaveClass(/\bunread\b/);
  await expect
    .poll(async () => (await readCalls(pane)).pop())
    .toEqual({ verb: "gmail.markUnread", args: { threadIds: ["t01"] } });
});

test("a refused mark-read puts the row back and says so", async ({ mountPane }) => {
  const pane = await mount(mountPane, FIXTURES, {
    appCalls: {
      ...CALLS,
      "gmail.markRead": [{ results: [{ status: "error", error: "upstream", message: "x" }] }],
    },
  } as PaneFixtures);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t01]").click();
  await expect(frame.getByText("Couldn't mark it read in Gmail.")).toBeVisible();
  await expect(frame.locator("#list li[data-id=t01]")).toHaveClass(/\bunread\b/);
});

test("the manifest's read-state verbs change only the UNREAD label", async () => {
  expect(MANIFEST.verbs["gmail.markRead"]).toMatchObject({
    tool: "batch_modify_gmail_message_labels",
    args: { threadIds: "list" },
    map: { thread_ids: "$args.threadIds", remove_label_ids: ["UNREAD"] },
  });
  expect(MANIFEST.verbs["gmail.markUnread"].map).toEqual({
    thread_ids: "$args.threadIds",
    add_label_ids: ["UNREAD"],
  });
  expect(MANIFEST.tiles[0].actions["gmail.open"].args).toEqual({
    messageId: "text",
    markRead: "boolean",
  });
});
