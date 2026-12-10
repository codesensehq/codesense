// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey } from "./fixtures/app-layout";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The right bar's rail ends in a Foreman button that shows the Foreman's page in the bar. The bar
 * has a header with an ✕ that closes it, and pressing the shown pin again closes it too. A closed
 * bar is the right pane hidden, so the rail goes with it until ⌘J.
 */

const TEAM_KEY = "acme/widgets:default";
const NOTES = "notes:scratch";

async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on&foremanLanding=off");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
    )
    .toBe(true);
  await openRightPane(page);
}

test("the Foreman button shows the Foreman in the bar @p1", async ({ page }) => {
  await open(page);
  const rail = page.getByRole("complementary", { name: "Pinned" });
  await rail.getByRole("button", { name: /^Foreman/ }).click();
  const body = page.locator('[data-tile-body^="doc:codesense/docs:"]');
  await expect(body).toHaveAttribute("data-tile-shown", "true");
  await expect(page.getByTestId("right-bar-header")).toContainText("Foreman");
  await expect(rail.getByRole("button", { name: "Foreman, open" })).toBeVisible();
});

test("the header's ✕ closes the bar, and so does pressing the shown pin again @p1", async ({
  page,
}) => {
  await open(page);
  const rail = page.getByRole("complementary", { name: "Pinned" });
  await rail.locator(`[data-pin="${NOTES}"]`).click();
  await expect(page.getByTestId("right-bar")).toBeVisible();
  await page.getByRole("button", { name: "Close right bar" }).click();
  await expect(page.getByTestId("right-bar")).toHaveCount(0);
  // The bar closed is the right pane hidden, which shows no rail; ⌘J brings both back.
  await expect(rail).toHaveCount(0);

  await openRightPane(page);
  await expect(page.getByTestId("right-bar")).toBeVisible();
  await rail.locator(`[data-pin="${NOTES}"]`).click();
  await expect(page.getByTestId("right-bar")).toHaveCount(0);
  await expect(rail).toHaveCount(0);
});
