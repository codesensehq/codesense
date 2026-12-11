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

test("rows that arrive above keep the person's scroll position, selection and focus", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  const rows = frame.locator("#list li[role=option]");
  await expect(rows).toHaveCount(15);
  // Newest first, so new mail lands above what the person reads.
  await frame.getByRole("tab", { name: "Everything" }).click();
  const listPane = frame.locator("#listPane");
  await listPane.evaluate((el) => (el.scrollTop = 300));
  // The first row in view, and how far down the pane it sits.
  const place = () =>
    listPane.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const row = [...el.querySelectorAll<HTMLElement>("li[role=option]")].find(
        (li) => li.getBoundingClientRect().bottom > top,
      )!;
      return { id: row.dataset.id, offset: Math.round(row.getBoundingClientRect().top - top) };
    });
  const before = await place();
  // The person opens a row in view, keeping the scroll.
  const picked = frame.locator(`#list li[data-id=${before.id}]`);
  await picked.focus();
  await picked.press("Enter");
  await expect(picked).toHaveAttribute("aria-selected", "true");
  const kept = await place();
  // Where the person's focus is, by element.
  const focus = () =>
    frame.locator("body").evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? `${el.tagName}#${el.id}[${el.dataset.id ?? ""}]` : null;
    });
  const focused = await focus();

  // New mail arrives above.
  await frame.locator("#refresh").dispatchEvent("click");
  await expect(rows).toHaveCount(16);
  expect(await place()).toEqual(kept);
  expect(await listPane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(frame.locator(`#list li[data-id=${before.id}]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(await focus()).toBe(focused);
});

test("an agent drives the search box generically, by ref, and sees the filtered list", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await frame.evaluate(() => {
    (window as any).__codesenseDriverTiming = { highlightMs: 0, charMs: 5, settleMs: 0 };
  });
  const rows = frame.locator("#list li[role=option]");
  await expect(rows).toHaveCount(15);
  type Node = { ref: string; role: string; name?: string; children?: Node[] };
  const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
  const read = await pane.drive({ kind: "snapshot" });
  if (!read.ok) throw new Error(read.error ?? "no answer");
  const search = flat(read.result.elements).find((n) => n.name === "Search mail")!;
  expect(search.role).toBe("searchbox");
  const typed = await pane.drive({
    kind: "act",
    action: "type",
    ref: search.ref,
    text: "from:grace@example.com",
  });
  expect(typed).toMatchObject({ ok: true, result: { status: "ok", typed: 22 } });
  const searches = async () =>
    (await reads(pane)).filter((r) => r.tool === "search_gmail_messages");
  await expect
    .poll(async () => (await searches()).pop()?.args.query)
    .toBe("in:inbox from:grace@example.com");
  await expect(rows).toHaveCount(1);
  await expect(frame.locator("#list li[data-id=t03]")).toBeVisible();
  const after = await pane.drive({ kind: "snapshot" });
  if (!after.ok) throw new Error(after.error ?? "no answer");
  const options = flat(after.result.elements).filter((n) => n.role === "option");
  expect(options).toHaveLength(1);
});

for (const [kind, words] of [
  ["needs-login", "sign in again"],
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

test("state line: a server error shows the server's own reason", async ({ mountPane }) => {
  const reads = Object.fromEntries(
    READ_TOOLS.map((tool) => [
      tool,
      [
        {
          results: [
            {
              status: "error",
              error: "upstream",
              message: "the server failed: No module named 'rich'",
            },
          ],
        },
      ],
    ]),
  );
  const pane = await mount(mountPane, reads);
  const state = pane.frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "upstream");
  await expect(state).toHaveText(
    "Gmail answered with an error: the server failed: No module named 'rich'. Press Refresh to try again.",
  );
});

/** The fixtures, but the first inbox search answers needs-login. */
const NEEDS_LOGIN_FIRST: AppReads = {
  ...FIXTURES,
  search_gmail_messages: FIXTURES.search_gmail_messages.map((rule) =>
    JSON.stringify(rule.when) === JSON.stringify({ query: "in:inbox" })
      ? {
          ...rule,
          results: [
            {
              status: "error",
              error: "needs-login",
              message: "engine text",
              server: "google-workspace",
            },
            ...rule.results,
          ],
        }
      : rule,
  ),
};

test("needs-login offers Sign in again; a server's own sign-in is waited for, then the inbox loads", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, NEEDS_LOGIN_FIRST);
  const { frame } = pane;
  const state = frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "needs-login");
  const button = frame.locator("#signIn");
  await expect(button).toBeVisible();
  await expect(button).toHaveText("Sign in to google-workspace again");
  await button.click();
  await expect(state).toHaveAttribute("data-state", "signing-in");
  await expect(button).toBeHidden();
  // The tile reads again every few seconds; the next inbox search answers.
  await expect(state).toHaveAttribute("data-state", "ok", { timeout: 15_000 });
  await expect(frame.locator("#list li[role=option]").first()).toBeVisible();
  const signIns = (await calls(pane)).filter((c) => c[0] === "app_sign_in");
  expect(signIns).toHaveLength(1);
  // The button signs in to the source the needs-login answer named, and says which.
  expect(signIns[0][1].server).toBe("google-workspace");
});

test("a hub login that finishes reads again at once", async ({ mountPane }) => {
  const pane = await mount(mountPane, NEEDS_LOGIN_FIRST, {
    appSignIn: { status: "ok", started: true, signedIn: true },
  } as PaneFixtures);
  const { frame } = pane;
  await frame.locator("#signIn").click();
  await expect(frame.locator("#state")).toHaveAttribute("data-state", "ok", { timeout: 4_000 });
});

test("a sign-in that does not start says why and keeps the button", async ({ mountPane }) => {
  const pane = await mount(mountPane, NEEDS_LOGIN_FIRST, {
    appSignIn: {
      status: "error",
      error: "sign-in-failed",
      message: "the server's sign-in tool failed",
    },
  } as PaneFixtures);
  const { frame } = pane;
  await frame.locator("#signIn").click();
  const state = frame.locator("#state");
  await expect(state).toHaveAttribute("data-state", "sign-in-failed");
  await expect(state).toContainText("the server's sign-in tool failed");
  await expect(frame.locator("#signIn")).toBeVisible();
});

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
/** Lets the tile's own timers run for `ms` of wall time. */
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const verbCalls = async (pane: MountedPane) =>
  (await calls(pane))
    .filter((c) => c[0] === "app_call")
    .map((c) => ({ verb: c[1].verb, args: c[1].args }));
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

  // "Sent" stays up for about 3 s, so someone watching sees it, and then the compose view closes.
  await settle(1000);
  await expect(frame.locator("#compose")).toBeVisible();
  await expect(frame.locator("#cStatus")).toHaveText("Sent");
  await expect(frame.locator("#compose")).toBeHidden({ timeout: 5000 });
  await expect.poll(async () => (await lastView(pane, "gmail-threads")).state.compose).toBeNull();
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

test("a draft opened while the last one shows Sent stays open", async ({ mountPane }) => {
  const pane = await mount(mountPane);
  const { frame } = pane;
  await expect(frame.locator("#list li[role=option]")).toHaveCount(15);
  const first = {
    draftId: "r-201",
    to: "Alan Fixture <alan@example.com>",
    subject: "One",
    body: "a",
  };
  expect(await pane.act("gmail.showDraft", first)).toEqual({ ok: true });
  expect(await pane.act("gmail.showDraft", { draftId: "r-201", sent: true })).toEqual({ ok: true });
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "sent");

  // The next draft arrives inside the 3 s "Sent" shows for; the first one's close leaves it alone.
  const next = {
    draftId: "r-202",
    to: "Alan Fixture <alan@example.com>",
    subject: "Two",
    body: "b",
  };
  expect(await pane.act("gmail.showDraft", next)).toEqual({ ok: true });
  await settle(3500);
  await expect(frame.locator("#compose")).toBeVisible();
  await expect(frame.locator("#cSubject")).toHaveValue("Two");
  await expect(frame.locator("#cStatus")).toHaveAttribute("data-state", "agent");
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

// What an agent reads of the tile (tile_read's snapshot), flattened.
type TileNode = {
  ref: string;
  name?: string;
  text?: string;
  confirm?: true;
  children?: TileNode[];
};
const flatNodes = (nodes: TileNode[]): TileNode[] =>
  nodes.flatMap((n) => [n, ...flatNodes(n.children ?? [])]);
async function tileNodes(pane: MountedPane): Promise<TileNode[]> {
  const read = await pane.drive({ kind: "snapshot" });
  if (!read.ok) throw new Error(read.error ?? "no answer");
  return flatNodes(read.result.elements);
}
const tileNode = (nodes: TileNode[], name: string) => {
  const node = nodes.find((n) => n.name === name || n.text === name);
  if (!node) throw new Error(`no element ${name}`);
  return node;
};

test("Send is a confirm control to an agent, and an agent's click on it sends nothing", async ({
  mountPane,
}) => {
  const pane = await mount(mountPane, FIXTURES);
  const { frame } = pane;
  await frame.locator("#list li[data-id=t01]").click();
  await frame.getByRole("button", { name: "Reply" }).click();
  await frame.locator("#cBody").fill("Draft body.");

  const nodes = await tileNodes(pane);
  const send = tileNode(nodes, "Send");
  expect(send.confirm).toBe(true);
  expect(tileNode(nodes, "Save draft").confirm).toBeUndefined();

  const click = await pane.drive({ kind: "act", action: "click", ref: send.ref });
  expect(click.ok).toBe(true);
  expect(click.result).toMatchObject({ status: "confirm", target: { name: "Send" } });
  expect(await verbCalls(pane)).toEqual([]);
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
