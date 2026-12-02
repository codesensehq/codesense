// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Real-browser guards for what pops up from a terminal tile's chrome: nothing
 * that opens from a control may cover that control (or its neighbours), so it
 * can always be closed the way it was opened, and the caption's name shows no
 * hover card at all. The story lives in an agent chat's pins and, on a shell
 * tab, opens in the viewer from the caption.
 */

const BUG = "BUG-142";
const TAB = "sess-login-lead";
const SHELL = "sess-login-shell";

async function boot(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team");
  await page.getByRole("button", { name: "Full screen" }).click();
  await page.getByTestId(`tile-zoom-${BUG}`).click();
  await expect(page.getByTestId(`terminal-grid-caption-${TAB}`)).toBeVisible();
}

async function rect(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe("tile chrome popovers", () => {
  test.beforeEach(async ({ page }) => boot(page));

  test("a shell tab's caption opens its story in the viewer, its tooltip below the button", async ({
    page,
  }) => {
    await page.getByTestId(`terminal-tab-${SHELL}`).click();
    const open = page.getByTestId(`terminal-grid-caption-story-${SHELL}`);
    await expect(open).toHaveAccessibleName(/^Open story in viewer/);
    await open.hover();
    const tip = page.getByRole("tooltip");
    await expect(tip).toContainText("Open story in viewer");
    const t = await rect(tip);
    const b = await rect(open);
    expect(overlaps(t, b)).toBe(false);
    expect(t.y).toBeGreaterThanOrEqual(b.y + b.height - 1);
    await open.click();
    await expect(page.getByRole("heading", { name: "Fix login timeout", level: 1 })).toBeVisible();
  });

  test("an agent tab's caption has no story button; its chat pins the story first", async ({
    page,
  }) => {
    await expect(page.getByTestId(`terminal-grid-caption-story-${TAB}`)).toHaveCount(0);
    const pin = page.getByTestId("chat-overlay-story-pin");
    await expect(pin).toBeVisible();
    await expect(pin).toHaveAccessibleName(/^Story BUG-142, Fix login timeout/);
    const first = page.locator(".ibx-ov-pins > *").first();
    await expect(first).toHaveAttribute("data-testid", "chat-overlay-story-pin");
  });

  test("the story opens in the chat's place; Esc closes it, focus back on the pin", async ({
    page,
  }) => {
    const pin = page.getByTestId("chat-overlay-story-pin");
    await pin.click();
    const sheet = page.getByTestId("chat-overlay-story-sheet");
    await expect(sheet.getByRole("heading", { name: "Fix login timeout", level: 1 })).toBeVisible();
    await expect(pin).toHaveAttribute("aria-expanded", "true");
    expect(overlaps(await rect(sheet), await rect(pin))).toBe(false);
    await sheet.focus();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(pin).toBeFocused();
    await expect(pin).toHaveAttribute("aria-expanded", "false");
  });

  test("hovering a caption's name shows no hover card", async ({ page }) => {
    await page.getByTestId(`terminal-grid-caption-focus-${TAB}`).hover();
    await page.waitForTimeout(900);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("a caption icon's tooltip sits below the icon, never over it", async ({ page }) => {
    const icon = page.getByTestId(`chat-cli-switch-${TAB}-chat`);
    await icon.hover();
    const tip = page.getByRole("tooltip");
    await expect(tip).toBeVisible();
    const t = await rect(tip);
    const i = await rect(icon);
    expect(overlaps(t, i)).toBe(false);
    expect(t.y).toBeGreaterThanOrEqual(i.y + i.height - 1);
  });
});
