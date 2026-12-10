// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "../../support/quarantine-playwright";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

/**
 * The right area under the right slot: the rail's Foreman button (open in the right area, then
 * focus where it is open), an empty right area's "Nothing open here" with its "+ New tab" link, and
 * a right area 280 px wide, where tab names truncate and the ⋯ and × stay.
 */

const TEAM_KEY = "acme/widgets:default";
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => localStorage.setItem("mock.tilesBottomSlot", "on"));
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
});

const column = (page: Page) => page.getByTestId("right-slot-column");
const rail = (page: Page) => page.getByRole("complementary", { name: "Pinned" });

/** The workspace id the right area shows, or null. */
const rightShows = (page: Page) =>
  page.evaluate(async (module) => {
    const { useSlotAreas } = await import(/* @vite-ignore */ module);
    const key = useSlotAreas.getState().bindings.right as string | undefined;
    return key ? key.slice(key.indexOf("|") + 1) : null;
  }, "/src/features/shell/slots/slot-areas.ts");

/** Shows the right area and binds the first workspace its picker offers. */
async function bindFirst(page: Page) {
  await page.getByRole("button", { name: /^Expand right area/ }).click();
  await column(page)
    .getByRole("button", { name: /^Right pane: / })
    .click();
  await page
    .getByRole("listbox")
    .locator("[role=option]:not([aria-disabled=true])")
    .first()
    .click();
  await expect(column(page).locator("[data-tile-host]").first()).toBeVisible();
}

test("the Foreman button opens it in the right area, then focuses it where it is open @p0", async ({
  page,
}) => {
  const button = rail(page).getByRole("button", { name: "Foreman, open in right area" });
  await expect(button).toHaveAttribute("data-rail-state", "closed");
  await expect(button).toHaveAttribute("aria-pressed", "false");

  await button.click();
  await expect.poll(() => rightShows(page)).toBe(FOREMAN);
  await expect(column(page)).toBeVisible();
  await expect(button).toHaveAttribute("data-rail-state", "focused");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button).toHaveAttribute("aria-description", "Open, focused");
  await expect(button.locator("[data-rail-dot]")).toHaveCount(0);
  await expect(rail(page).locator("[data-rail-bar]")).toHaveCount(1);

  // Focus moves to main: the foreground icon and a dot say it is open elsewhere.
  await page.getByTestId("terminal-section").click({ position: { x: 400, y: 150 }, force: true });
  await expect(button).toHaveAttribute("data-rail-state", "elsewhere");
  await expect(button.locator("[data-rail-dot]")).toHaveCount(1);
  await expect(rail(page).locator("[data-rail-bar]")).toHaveCount(0);

  // A press focuses it: still the one area binding, nothing opened twice.
  await button.click();
  await expect(button).toHaveAttribute("data-rail-state", "focused");
  await expect.poll(() => rightShows(page)).toBe(FOREMAN);
});

test("an empty right area says what to do, and its link opens the + New tab menu @p0", async ({
  page,
}) => {
  await bindFirst(page);
  const empty = column(page).getByTestId("right-area-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("Nothing open here");
  await expect(empty).toContainText("or drag a tab in");
  await empty.getByRole("button", { name: "+ New tab" }).click();
  await expect(page.locator("[data-tile-new-tab-menu]")).toBeVisible();
});

test("at 280 px the right area truncates tab names, keeps ⋯ and ×, and stacks its split @p1", async ({
  page,
}) => {
  await bindFirst(page);
  // Narrow the right area to 280 px by its kept ratio.
  const width = async () => (await column(page).boundingBox())?.width ?? 0;
  const before = await width();
  await page.evaluate(
    (ratio) => window.__stores!.useViewerStore.getState().setRightPaneRatio(ratio),
    0.33 * (280 / before),
  );
  await expect.poll(async () => Math.abs((await width()) - 280)).toBeLessThan(4);

  // Two tabs in the one tile: Notes and Inbox.
  for (const row of ["Notes", "Inbox"]) {
    await column(page).getByRole("button", { name: "New tab", exact: true }).first().click();
    await page.locator(`[data-new-tab-row="${row}"]`).first().click();
    await expect(page.locator("[data-tile-new-tab-menu]")).toHaveCount(0);
  }
  const bar = column(page).locator('[role="tablist"]:visible').first();
  await expect(bar).toBeVisible();
  const box = await bar.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(box.scroll).toBeLessThanOrEqual(box.client + 1);
  const more = column(page).getByRole("button", { name: /^More for / });
  const close = column(page).getByRole("button", { name: /^Close / });
  await expect(more.first()).toBeVisible();
  await expect(close.first()).toBeVisible();
  const colBox = (await column(page).boundingBox())!;
  for (const el of [more.first(), close.first()]) {
    const b = (await el.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(colBox.x + colBox.width + 1);
  }

  // Split Down stacks the two tiles top over bottom, in a column that is still 280 px wide.
  await column(page).locator('[role="tab"]:visible').first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Down" }).click();
  const hosts = column(page).locator("[data-tile-body]:visible");
  await expect.poll(() => hosts.count()).toBeGreaterThanOrEqual(2);
  const a = (await hosts.nth(0).boundingBox())!;
  const b = (await hosts.nth(1).boundingBox())!;
  expect(Math.abs(a.x - b.x)).toBeLessThan(4);
  expect(a.y).not.toBe(b.y);
  expect(Math.abs((await width()) - 280)).toBeLessThan(4);
});
