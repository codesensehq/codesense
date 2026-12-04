// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

/**
 * With tiles on, the Agents dock names no team: its Filter and arrange menu has no Teams section
 * and no By team arrange, and the header has no Agents view switch. It runs in the mock backend's
 * two-team world (`?agents=teams`); `agents-pane-review.spec.ts` is the tiles-off twin that draws
 * all of them.
 */
test("the dock's Filter and arrange menu and header show no team controls @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?tiles=on&agents=teams");

  const rows = page.locator(".ag-row:not(.ag-ghost)");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("agents-team-group")).toHaveCount(0);

  await page.getByTestId("agents-filter-field").hover();
  await page.getByRole("button", { name: "Filter and arrange", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "Filter and arrange agents" });
  await expect(menu).toBeVisible();

  // Positive controls: the arrange choices that remain.
  await expect(menu.getByRole("radio", { name: "By status", exact: true })).toBeVisible();
  await expect(menu.getByRole("radio", { name: "By manager", exact: true })).toBeVisible();

  await expect(menu.getByText("Teams", { exact: true })).toHaveCount(0);
  await expect(menu.getByRole("radio", { name: "By team" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Agents view" })).toHaveCount(0);
});
