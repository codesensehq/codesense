// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey } from "./fixtures/app-layout";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The right bar folds completely and comes back from an edge handle, like the bottom pane: folded,
 * no rail icons draw, only a thin edge at the window's right. A click reopens the bar at its last
 * width, a drag out opens it at the dragged width, and dragging an open bar below half its floor
 * folds it ("Release to collapse"). ⌘J still toggles.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

const rail = (page: Page) => page.getByRole("complementary", { name: "Pinned" });
const edgeHandle = (page: Page) => page.getByTestId("right-edge-handle");
const barWidth = (page: Page) =>
  page.evaluate(() => {
    const r = document.querySelector('[data-testid="right-bar"]')?.getBoundingClientRect();
    return r ? Math.round(r.width) : null;
  });
const paneOpen = (page: Page) =>
  page.evaluate(() => window.__stores!.useViewerStore.getState().rightPaneOpen);

/** Launches wide with the bar docked open on its first pin. */
async function launchDocked(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await openRightPane(page);
  await rail(page)
    .getByRole("button", { name: /pinned/ })
    .first()
    .click();
  await expect(page.getByTestId("right-bar")).toBeVisible();
}

/** Folds the bar as ⌘J does. */
const fold = (page: Page) =>
  page.evaluate(() => window.__stores!.useViewerStore.getState().setRightPaneOpen(false));

test("folded, the right bar draws no icons, only an edge handle a click reopens at its last width @p0", async ({
  page,
}) => {
  await launchDocked(page);
  const before = await barWidth(page);
  expect(before).not.toBeNull();

  await fold(page);
  await expect(rail(page)).toHaveCount(0);
  await expect(edgeHandle(page)).toBeVisible();
  const edge = (await edgeHandle(page).boundingBox())!;
  // The handle sits at the window's right edge.
  expect(edge.x + edge.width).toBeGreaterThan(1600 - 20);

  await edgeHandle(page).click();
  await expect.poll(() => paneOpen(page)).toBe(true);
  await expect(rail(page)).toBeVisible();
  await expect.poll(() => barWidth(page)).toBe(before);
});

test("a drag out of the folded edge opens the bar at the dragged width @p0", async ({ page }) => {
  await launchDocked(page);
  await fold(page);
  const edge = (await edgeHandle(page).boundingBox())!;
  const y = edge.y + edge.height / 2;
  const x = edge.x + edge.width / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 200, y, { steps: 8 });
  await page.mouse.move(x - 400, y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => paneOpen(page)).toBe(true);
  // About 400 px, the drag's distance (the floor is 220 px).
  await expect.poll(async () => Math.abs((await barWidth(page))! - 400)).toBeLessThan(40);
});

test("dragging the open bar below half its floor folds it @p0", async ({ page }) => {
  await launchDocked(page);
  const handle = page.getByTestId("right-bar-handle");
  const box = (await handle.boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(1600 - 40, y, { steps: 12 });
  await expect(page.getByText("Release to collapse").first()).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => paneOpen(page)).toBe(false);
  await expect(edgeHandle(page)).toBeVisible();
});
