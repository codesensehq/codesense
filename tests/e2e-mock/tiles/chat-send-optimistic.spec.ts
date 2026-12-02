// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * A chat send shows at once, pending, before the backend answers (frontend mock backend). The
 * backend's send is held open for the whole test, so what the spec sees is the optimistic row
 * alone: it is in the thread within 100 ms of the Enter, the box is empty and still focused, and a
 * second message can be written and sent while the first is still pending.
 */

const BUDGET_MS = 100;

type Probe = { key?: number; row?: number };
declare global {
  interface Window {
    __sendProbe?: Probe;
  }
}

/** Hold `command` open for good: the page's call to it never settles. */
async function holdOpen(page: Page, command: string, inbox = false) {
  await page.addInitScript(
    ({ held, withInbox }) => {
      type Internals = { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> };
      const now = Date.now();
      const thread = (handle: string) => ({
        handle,
        roles: [],
        messages: Array.from({ length: 30 }, (_, i) => ({
          id: i + 1,
          team: { org: "acme", team: "widgets" },
          from: i % 3 === 2 ? "human" : handle,
          fromName: i % 3 === 2 ? "You" : "lead",
          to: i % 3 === 2 ? handle : "human",
          toName: i % 3 === 2 ? "lead" : "You",
          toRole: null,
          text: `line ${i + 1}`,
          contentType: "markdown",
          createdAtMs: now - (30 - i) * 60_000,
          inReplyTo: null,
          via: null,
          replyTo: null,
          summary: null,
          unread: false,
          delivery: null,
        })),
      });
      let inner: Internals | undefined;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => inner,
        set: (v: Internals) => {
          const orig = v.invoke.bind(v);
          v.invoke = (cmd, args) => {
            if (cmd === held) return new Promise(() => {});
            if (withInbox && (cmd === "list_session_inbox" || cmd === "list_thread_inbox"))
              return Promise.resolve(thread(String(args?.handle ?? args?.session ?? "x")));
            return orig(cmd, args);
          };
          inner = v;
        },
      });
    },
    { held: command, withInbox: inbox },
  );
}

/** Time the first Enter and the first pending row after it, in the page's own clock. */
async function probe(page: Page, rowSelector: string) {
  await page.evaluate((selector) => {
    const t: Probe = {};
    window.__sendProbe = t;
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Enter" && t.key === undefined) t.key = performance.now();
      },
      true,
    );
    const seen = () => {
      if (t.key !== undefined && t.row === undefined && document.querySelector(selector))
        t.row = performance.now();
    };
    new MutationObserver(seen).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  }, rowSelector);
}

const elapsed = (page: Page) =>
  page.evaluate(() => {
    const t = window.__sendProbe!;
    return t.key !== undefined && t.row !== undefined ? t.row - t.key : null;
  });

test.describe("a chat send shows at once", () => {
  test("the story chat: a text send is in the log within the budget, the box free and focused @p1", async ({
    page,
  }) => {
    await holdOpen(page, "workspace_chat_send");
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto("/?harness=gif-composer&host=inbox&w=440&h=640&theme=dark&consent=1&fail=0");
    const box = page.getByLabel("Compose message");
    await expect(box).toBeVisible();
    await probe(page, ".wc-msg[data-send='sending']");
    await box.click();
    await box.fill("shipping the fix");
    await page.keyboard.press("Enter");

    const row = page.locator(".wc-msg[data-send='sending']", { hasText: "shipping the fix" });
    await expect(row).toBeVisible();
    await expect.poll(() => elapsed(page)).not.toBeNull();
    expect(await elapsed(page)).toBeLessThan(BUDGET_MS);
    await expect(box).toHaveValue("");
    await expect(box).toBeFocused();
    await expect(box).toBeEditable();

    // The send is still open, and the next message goes out beside it.
    await box.fill("and a second one");
    await page.keyboard.press("Enter");
    await expect(
      page.locator(".wc-msg[data-send='sending']", { hasText: "and a second one" }),
    ).toBeVisible();
    await expect(page.locator(".wc-msg[data-send='sending']")).toHaveCount(2);
  });

  test("the agent chat: a text send is in the thread within the budget, the box free and focused @p1", async ({
    page,
  }) => {
    await holdOpen(page, "send_inbox_as_human", true);
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.goto("/?agents=team");
    await page.getByRole("button", { name: "Full screen" }).click();
    await page.getByTestId("chat-cli-switch-sess-login-lead-chat").click();
    const chat = page.getByTestId("chat-overlay");
    const box = chat.locator("textarea[aria-label='Message']");
    await expect(box).toBeVisible();
    await probe(page, ".ibx-m[data-send='sending']");
    await box.click();
    await box.fill("is the build green?");
    await page.keyboard.press("Enter");

    const row = chat.locator(".ibx-m[data-send='sending']", { hasText: "is the build green?" });
    await expect(row).toBeVisible();
    await expect.poll(() => elapsed(page)).not.toBeNull();
    expect(await elapsed(page)).toBeLessThan(BUDGET_MS);
    await expect(box).toHaveValue("");
    await expect(box).toBeFocused();
    await expect(box).toBeEditable();

    await box.fill("never mind");
    await page.keyboard.press("Enter");
    await expect(chat.locator(".ibx-m[data-send='sending']")).toHaveCount(2);
  });
});
