// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * The reaction button on another's message in an agent's chat overlay (frontend mock backend,
 * `?agents=team` world) opens one popover attached to it: the strip, and "All emoji" grown in the
 * same popover. It opens under the button, flips above it near the bottom of the window, never
 * moves the list, and the reaction lands in the button's corner.
 *
 * The mock backend has no session inbox, so `list_session_inbox` is answered here with a
 * generated conversation.
 */

const AGENT_TAB = "sess-login-lead";
const MESSAGES = 13;
// The newest message is the agent's; the one before it is yours, and has no "+".
const THEIRS = `acme/widgets#${MESSAGES}`;
const MINE = `acme/widgets#${MESSAGES - 1}`;
// An early message of the agent's, scrolled into the list's top half.
const EARLY = "acme/widgets#4";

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
  await page.getByTestId("reaction-popover").getByRole("button", { name: "All emoji" }).click();
  const picker = page.getByTestId("reaction-popover").getByRole("dialog", { name: "All emoji" });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("searchbox")).toBeFocused();
  // In the window, and inside the popover attached to the button.
  const box = (await picker.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  await expect(page.getByTestId("reaction-popover").getByRole("dialog")).toBeVisible();
  // The strip's row at the bottom may nudge the list down to the end, and nothing moves it up.
  expect(await msgs.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(before);
  await expect
    .poll(() => msgs.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThan(5);
});

type Box = { x: number; y: number; width: number; height: number };
const near = (a: Box, b: Box) =>
  Math.hypot(a.x + a.width / 2 - (b.x + b.width / 2), a.y + a.height / 2 - (b.y + b.height / 2));

test("the reaction popover opens under its button, grows in place, and the reaction lands beside the button @p1", async ({
  page,
}) => {
  await boot(page);
  await page.getByTestId(`chat-cli-switch-${AGENT_TAB}-chat`).click();
  const msgs = page.getByTestId("chat-overlay").getByTestId("ibx-msgs");
  const row = msgs.locator(`[data-mid="${EARLY}"]`);
  await row.scrollIntoViewIfNeeded();
  await msgs.evaluate((el, mid) => {
    const r = el.querySelector(`[data-mid="${mid}"]`)!;
    el.scrollTop += r.getBoundingClientRect().top - el.getBoundingClientRect().top - 80;
  }, EARLY);
  await row.hover();
  const add = row.getByRole("button", { name: /^React to/ });
  await add.click();
  const pop = page.getByTestId("reaction-popover");
  await expect(pop).toBeVisible();
  const button = (await add.boundingBox())!;
  const first = (await pop.boundingBox())!;
  // Attached: just under the button, starting at its side, not across the chat.
  expect(first.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(first.y - (button.y + button.height)).toBeLessThan(16);
  expect(Math.abs(first.x - button.x)).toBeLessThan(first.width);

  // All emoji grows this same popover; it stays attached at the same top.
  await pop.getByRole("button", { name: "All emoji" }).click();
  await expect(pop.getByRole("dialog", { name: "All emoji" })).toBeVisible();
  const grown = (await pop.boundingBox())!;
  expect(grown.height).toBeGreaterThan(first.height + 100);
  expect(Math.abs(grown.y - first.y)).toBeLessThan(2);
  await expect(page.getByRole("dialog", { name: "All emoji" })).toHaveCount(1);

  // A strip pick: the reaction shows on that message, in the button's corner.
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await row.hover();
  await add.click();
  await page
    .getByTestId("reaction-popover")
    .locator(".ibx-rx-strip button[data-e]")
    .first()
    .click();
  const tapback = row.locator(".ibx-tapback").first();
  await expect(tapback).toBeVisible();
  expect(near((await tapback.boundingBox())!, (await add.boundingBox())!)).toBeLessThan(48);
});

test("near the bottom of the window the reaction popover flips above its button @p1", async ({
  page,
}) => {
  await boot(page);
  await page.getByTestId(`chat-cli-switch-${AGENT_TAB}-chat`).click();
  const msgs = page.getByTestId("chat-overlay").getByTestId("ibx-msgs");
  const row = msgs.locator(`[data-mid="${THEIRS}"]`);
  await expect
    .poll(() => msgs.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThan(2);
  // The newest message sits at the list's bottom, over the composer: no room under it.
  await page.setViewportSize({ width: 1600, height: 700 });
  await row.hover();
  const add = row.getByRole("button", { name: /^React to/ });
  await add.click();
  const pop = page.getByTestId("reaction-popover");
  await pop.getByRole("button", { name: "All emoji" }).click();
  await expect(pop.getByRole("dialog", { name: "All emoji" })).toBeVisible();
  const button = (await add.boundingBox())!;
  const box = (await pop.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(button.y + 1);
  expect(button.y - (box.y + box.height)).toBeLessThan(16);
  expect(box.y).toBeGreaterThanOrEqual(0);
});
