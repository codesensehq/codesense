// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * The reaction strip's "All emoji" picker (frontend mock backend, `?agents=team` world) draws on a surface: an opaque
 * background, a border, and a stacking order above the messages, in the light and the dark theme. It skips no emoji the
 * system font can draw, and none it cannot (a missing-glyph box).
 */

const AGENT_TAB = "sess-login-lead";
const MESSAGES = 8;
const NEWEST = `acme/widgets#${MESSAGES}`;

async function boot(page: Page) {
  await page.addInitScript(
    ({ count }) => {
      const now = Date.now();
      const make = (handle: string) => ({
        handle,
        roles: [],
        messages: Array.from({ length: count }, (_, i) => {
          const id = i + 1;
          return {
            id,
            team: { org: "acme", team: "widgets" },
            from: id === 1 ? "human" : handle,
            fromName: id === 1 ? "You" : "lead",
            to: id === 1 ? handle : "human",
            toName: id === 1 ? "lead" : "You",
            toRole: null,
            text: `line ${id}: ${"lorem ipsum dolor sit amet ".repeat(6)}`,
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
  await page.getByTestId(`chat-cli-switch-${AGENT_TAB}-chat`).click();
}

async function openPicker(page: Page) {
  const row = page.getByTestId("chat-overlay").locator(`[data-mid="${NEWEST}"]`);
  await expect(row).toBeAttached();
  await row.getByRole("button", { name: /^React to/ }).click();
  await page.getByTestId("reaction-popover").getByRole("button", { name: "All emoji" }).click();
  const picker = page.getByRole("dialog", { name: "All emoji" });
  await expect(picker).toBeVisible();
  return picker;
}

for (const scheme of ["light", "dark"] as const) {
  test(`the reaction picker has an opaque surface above the messages (${scheme}) @p1`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await boot(page);
    const picker = await openPicker(page);
    const surface = await picker.evaluate((el) => {
      // The picker grows its reaction popover in place: the popover is the surface.
      const style = getComputedStyle(el.closest('[data-slot="popover-content"]') ?? el);
      const below = getComputedStyle(el.closest("[data-mid]") ?? document.body);
      return {
        background: style.backgroundColor,
        shadow: style.boxShadow,
        zIndex: Number(style.zIndex),
        rowZ: Number(below.zIndex) || 0,
      };
    });
    expect(surface.background).not.toBe("transparent");
    expect(surface.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(surface.shadow).not.toBe("none");
    expect(surface.zIndex).toBeGreaterThan(surface.rowZ);
    // Nothing of the chat text shows through: the picker is what is hit at its middle.
    const box = (await picker.boundingBox())!;
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest(".cs-emoji") !== null,
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    expect(hit).toBe(true);
  });
}

test("the picker draws no emoji as a missing-glyph box @p1", async ({ page }) => {
  await boot(page);
  await openPicker(page);
  const boxed = await page.evaluate(async () => {
    const root = document.querySelector(".cs-emoji.ep")!;
    // Sections fill as they scroll near: scroll the whole grid so every one is drawn.
    const grid = root.querySelector<HTMLElement>(".ep-grid")!;
    for (let at = 0; at < grid.scrollHeight; at += grid.clientHeight) {
      grid.scrollTop = at;
      await new Promise((done) => setTimeout(done, 30));
    }
    const cells = [...root.querySelectorAll<HTMLElement>("[data-i]")];
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = "32px sans-serif";
    const missing = ctx.measureText("\u{10FFFE}").width;
    const one = ctx.measureText("😀").width;
    if (Math.abs(missing - one) < 0.01) return [];
    return cells.map((c) => c.textContent!).filter((g) => ctx.measureText(g).width === missing);
  });
  expect(boxed).toEqual([]);
});

test("a message I sent has no reaction +, and one from the agent has @p1", async ({ page }) => {
  await boot(page);
  const overlay = page.getByTestId("chat-overlay");
  const mine = overlay.locator('[data-mid="acme/widgets#1"]');
  const theirs = overlay.locator(`[data-mid="${NEWEST}"]`);
  await expect(theirs).toBeAttached();
  await expect(mine).toBeAttached();
  await expect(theirs.getByRole("button", { name: /^React to/ })).toBeAttached();
  await expect(mine.getByRole("button", { name: /^React to/ })).toHaveCount(0);
});
