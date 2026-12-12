// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey } from "./fixtures/app-layout";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The right bar in a window too narrow to dock it, in the app itself with tiles on: the bar folds
 * to its toggle, which says so, and opens the shown pin's body over the right of the tiles at the
 * bar's floor, with no handle. Esc closes it. Widened, the bar docks beside the tiles again.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** The box of the first element `selector` matches, or null. */
const boxOf = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const r = document.querySelector(selector)?.getBoundingClientRect();
    return r ? [Math.round(r.x), Math.round(r.width)] : null;
  }, selector);

test("a narrow window folds the bar, opens it over the tiles, and docks it again when wide @p1", async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 800 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await openRightPane(page);

  const toggle = page.getByRole("button", { name: /^Right bar/ });
  await expect(toggle).toHaveAccessibleName(
    "Right bar, opens over the tiles: window too narrow to dock it",
  );
  await expect(toggle).toHaveAttribute("title", "Open over the tiles: window too narrow to dock");

  await toggle.click();
  const over = page.locator('[data-tile-pane="over"]');
  await expect(over).toHaveCount(1);
  await expect(over).toBeVisible();
  await expect(toggle).toHaveAccessibleName("Right bar, open over the tiles");
  expect((await over.boundingBox())!.width).toBeCloseTo(220, 0);
  await expect(page.getByTestId("right-bar-handle")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Right bar open over your tiles" }),
  ).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(over).toHaveCount(0);

  await page.setViewportSize({ width: 1600, height: 950 });
  await expect(toggle).toHaveAccessibleName("Right bar");
  // The pane stayed open, so the bar docks on its own once the window is wide.
  const bar = page.getByTestId("right-bar");
  await expect(bar).toBeVisible();
  await expect(page.getByTestId("right-bar-handle")).toBeVisible();
  await expect(page.locator('[data-tile-pane="over"]')).toHaveCount(0);
  await expect
    .poll(async () => {
      const shown = await page.evaluate(() => {
        const body = document.querySelector('[data-tile-pane=""]')?.getBoundingClientRect();
        return body ? [Math.round(body.x), Math.round(body.width)] : null;
      });
      return (
        JSON.stringify(shown) === JSON.stringify(await boxOf(page, '[data-testid="right-bar"]'))
      );
    })
    .toBe(true);
});
