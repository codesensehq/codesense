// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, longMarkdown, openFileTiles, pressMod } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * The nav changes only when the person changes it. Tiles that would sit under the 250 px floor
 * fold to rails and never fold the nav; a nav the person collapsed opens on the first click of
 * its border and on ⌘B, and stays open.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "other.md": longMarkdown("Other", "kettles", 10),
  "paper.md": longMarkdown("Paper", "ribbons", 10),
};
const TREE = split(
  "row",
  ["guide.md", "other.md", "paper.md"].map((path) => leaf(docKey(path))),
);

const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });
const navWidth = async (page: Page) => (await nav(page).boundingBox())?.width ?? 0;
const navOpen = async (page: Page) => (await navWidth(page)) > 100;
const border = (page: Page) => page.getByTestId("nav-collapse-divider").locator("visible=true");

/** The nav stays open for a while: no fold lands after the expand settles. */
async function staysOpen(page: Page) {
  await expect.poll(() => navOpen(page)).toBe(true);
  // Long enough for the tile host to measure and solve again.
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(100);
    expect(await navOpen(page)).toBe(true);
  }
}

test("with tiles under the floor, the nav stays open and tiles fold to rails @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, TREE, FILES);
  await expect.poll(() => navOpen(page), { timeout: 30_000 }).toBe(true);
  const before = await navWidth(page);
  // Three tiles in what a 900 px window leaves beside the nav can't all keep 250 px.
  await page.setViewportSize({ width: 900, height: 950 });
  await expect(page.locator("[data-tile-rail]").locator("visible=true").first()).toBeVisible();
  await staysOpen(page);
  expect(await navWidth(page)).toBe(before);
});

test("with tiles under the floor, a collapsed nav opens on the first click and on ⌘B, and stays open @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, TREE, FILES);
  await page.setViewportSize({ width: 900, height: 950 });
  await expect(page.locator("[data-tile-rail]").locator("visible=true").first()).toBeVisible();

  // The person collapses it, then opens it with one click of its border.
  await pressMod(page, "b");
  await expect.poll(() => navOpen(page)).toBe(false);
  await border(page).click();
  await staysOpen(page);

  // And again with the key.
  await pressMod(page, "b");
  await expect.poll(() => navOpen(page)).toBe(false);
  await pressMod(page, "b");
  await staysOpen(page);
});
