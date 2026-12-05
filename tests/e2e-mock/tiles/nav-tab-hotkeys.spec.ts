// SPDX-License-Identifier: MIT
import { skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * With tiles on, ⌥⌘X, ⌥⌘I and ⌥⌘S show the nav's Context, Agents and Workspaces tab from a focused
 * terminal, opening the nav when it was collapsed; the chord of the tab already showing collapses
 * the nav, and another tab's chord switches without collapsing it.
 */

test.describe.configure({ timeout: 120_000 });

const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });
const navOpen = async (page: Page) => ((await nav(page).boundingBox())?.width ?? 0) > 100;
const tab = (page: Page, view: string) => page.locator(`[data-nav-view="${view}"]`).first();

/** Presses ⌥⌘`key` as the app reads the platform: ⌘ on a Mac, Ctrl elsewhere. */
async function press(page: Page, key: string) {
  const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+Alt+${key}`);
}

test("the nav tab chords show their tab from a focused terminal, and a repeat collapses @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect(tab(page, "context")).toBeVisible({ timeout: 60_000 });

  // A focused terminal, where an unhandled chord would become shell input.
  const term = page.locator(".xterm").locator("visible=true").first();
  await term.click();
  await expect(page.locator(".xterm-helper-textarea:focus")).toHaveCount(1);

  // ⌥⌘I from the terminal shows Agents.
  await press(page, "i");
  await expect(tab(page, "agents")).toHaveAttribute("aria-checked", "true");
  expect(await navOpen(page)).toBe(true);

  // Another tab's chord switches without collapsing.
  await press(page, "s");
  await expect(tab(page, "workspaces")).toHaveAttribute("aria-checked", "true");
  expect(await navOpen(page)).toBe(true);
  await press(page, "x");
  await expect(tab(page, "context")).toHaveAttribute("aria-checked", "true");
  expect(await navOpen(page)).toBe(true);

  // A repeat collapses the nav; the chord again opens it on that tab.
  await press(page, "x");
  await expect.poll(() => navOpen(page)).toBe(false);
  await press(page, "x");
  await expect.poll(() => navOpen(page)).toBe(true);
  await expect(tab(page, "context")).toHaveAttribute("aria-checked", "true");

  // A collapsed nav opens on a different tab's chord, showing that tab.
  await press(page, "x");
  await expect.poll(() => navOpen(page)).toBe(false);
  await press(page, "i");
  await expect.poll(() => navOpen(page)).toBe(true);
  await expect(tab(page, "agents")).toHaveAttribute("aria-checked", "true");
  await press(page, "i");
  await expect.poll(() => navOpen(page)).toBe(false);
});
