// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * The reaction strip's "+" on another's message in an agent's chat overlay (frontend mock backend, `?agents=team`
 * world) opens the full emoji picker in view, inside the list, and does not move the list.
 *
 * The mock backend has no session inbox, so `list_session_inbox` is answered here with a
 * generated conversation.
 */

const AGENT_TAB = "sess-login-lead";
const MESSAGES = 13;
// The newest message is the agent's; the one before it is yours, and has no "+".
const THEIRS = `acme/widgets#${MESSAGES}`;
const MINE = `acme/widgets#${MESSAGES - 1}`;

async function boot(page: Page) {
  await page.addInitScript(
    ({ count }) => {
      const now = Date.now();
      const make = (handle: string) => ({
        handle,
        roles: [],
        messages: Array.from({ length: count }, (_, i) => {
          const id = i + 1;
          const mine = id % 3 === 0;
          return {
            id,
            team: { org: "acme", team: "widgets" },
            from: mine ? "human" : handle,
            fromName: mine ? "You" : "lead",
            to: mine ? handle : "human",
            toName: mine ? "lead" : "You",
            toRole: null,
            text: `line ${id}: ${"lorem ipsum dolor sit amet ".repeat((id % 4) * 3 + 1)}`,
            contentType: "markdown",
            createdAtMs: now - (count - id) * 60_000,
            inReplyTo: null,
            via: null,
            replyTo: null,
            summary: null,
            unread: false,
            delivery: null,
          };
        }),
      });
      type Internals = { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> };
      let inner: Internals | undefined;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => inner,
        set: (v: Internals) => {
          const orig = v.invoke.bind(v);
          v.invoke = (cmd, args) => {
            // No role read: the chat falls back to the thread read answered here.
            if (cmd === "list_role_chat") return Promise.resolve(undefined);
            return cmd === "list_session_inbox" || cmd === "list_thread_inbox"
              ? Promise.resolve(make(String(args?.handle ?? args?.session ?? "x")))
              : orig(cmd, args);
          };
          inner = v;
        },
      });
    },
    { count: MESSAGES },
  );
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team");
  await page.getByRole("button", { name: "Full screen" }).click();
}

test("the strip's + opens the full emoji picker in view and leaves the scroll alone @p1", async ({
  page,
}) => {
  await boot(page);
  await page.getByTestId(`chat-cli-switch-${AGENT_TAB}-chat`).click();
  const overlay = page.getByTestId("chat-overlay");
  const msgs = overlay.getByTestId("ibx-msgs");
  const row = msgs.locator(`[data-mid="${THEIRS}"]`);
  await expect(row).toBeAttached();
  await expect
    .poll(() => msgs.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThan(2);
  const before = await msgs.evaluate((el) => el.scrollTop);
  // Your own message offers no "+".
  await msgs.locator(`[data-mid="${MINE}"]`).hover();
  await expect(
    msgs.locator(`[data-mid="${MINE}"]`).getByRole("button", { name: /^React to/ }),
  ).toHaveCount(0);
  // The "+" shows when the pointer is over another's message.
  await row.hover();
  await row.getByRole("button", { name: /^React to/ }).click();
  await row.getByRole("button", { name: "All emoji" }).click();
  const picker = overlay.getByRole("dialog", { name: "All emoji" });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("searchbox")).toBeFocused();
  const box = (await picker.boundingBox())!;
  const list = (await msgs.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(list.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(list.x + list.width + 1);
  expect(box.y).toBeGreaterThanOrEqual(list.y - 1);
  expect(box.y + box.height).toBeLessThanOrEqual(list.y + list.height + 1);
  // The strip's row at the bottom may nudge the list down to the end, and nothing moves it up.
  expect(await msgs.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(before);
  await expect
    .poll(() => msgs.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThan(5);
});
