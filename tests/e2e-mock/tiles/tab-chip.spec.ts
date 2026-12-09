// SPDX-License-Identifier: MIT
import { expect, test, type Locator } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A tab's team chip in a narrow tile, laid out by the engine: a long name truncates and the
 * chip after it stays whole, inside its tab and its tile. The tile is laid out at 15%, and the
 * width floor holds it at 250 px.
 */

// The team the app opens on, and an HTML file from a team in another org.
const TEAM_KEY = "codesense/docs:getting-started";
const NAME = "a-very-long-handbook-name-that-cannot-fit-in-a-narrow-tile.html";
const DOC = `doc:acme/widgets:default/${NAME}`;
const NEIGHBOUR = "inbox:codesense/docs";

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test("a long tab name truncates and its team chip stays whole in a narrow tile @p0", async ({
  page,
}) => {
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, {
    ...split("row", [leaf(DOC), leaf(NEIGHBOUR)]),
    sizes: [15, 85],
  });

  const frame = page.locator(`[data-tile-frame="${DOC}"]`);
  const tab = frame.locator(`[data-tile-tab="${DOC}"] [role="tab"]`);
  const chip = tab.locator("[data-tile-tab-chip]");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText("default");
  // The name is cut: it, or the head it ellipsizes, overflows the room it is given.
  const cut = await tab
    .locator("[data-tile-tab-name]")
    .evaluate((name) =>
      [name, ...name.querySelectorAll("*")].some((el) => el.scrollWidth > el.clientWidth),
    );
  expect(cut).toBe(true);

  const [tile, pill, mark] = [await boxOf(frame), await boxOf(tab), await boxOf(chip)];
  // 15% is under the 250 px floor, so the tile is held at it.
  expect(tile.width).toBeGreaterThanOrEqual(249);
  expect(mark.width).toBeGreaterThan(0);
  expect(mark.x).toBeGreaterThanOrEqual(pill.x);
  expect(mark.x + mark.width).toBeLessThanOrEqual(pill.x + pill.width);
  expect(pill.x + pill.width).toBeLessThanOrEqual(tile.x + tile.width + 0.5);
});

test("an HTML tab's source sits in its tile, not in the tab bar, and drops in a narrow tile (SV-TW-331) @p1", async ({
  page,
}) => {
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, {
    ...split("row", [leaf(DOC), leaf(NEIGHBOUR)]),
    sizes: [60, 40],
  });
  const frame = page.locator(`[data-tile-frame="${DOC}"]`);
  // The bar carries no identity; the source line is the tile's own chrome, under the bar.
  await expect(frame.locator("[data-tile-identity]")).toHaveCount(0);
  const line = frame.locator("[data-tile-source-line]");
  await expect(line).toBeVisible();
  await expect(line).toContainText("default · acme/widgets");
  const bar = await boxOf(frame.getByTestId("tile-tab-bar"));
  expect((await boxOf(line)).y).toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);

  // Narrow, the line drops first; the tab's chip stays whole inside its pill.
  await writeLayout(page, TEAM_KEY, {
    ...split("row", [leaf(DOC), leaf(NEIGHBOUR)]),
    sizes: [15, 85],
  });
  await expect(line).toHaveCount(0);
  const tab = frame.locator(`[data-tile-tab="${DOC}"] [role="tab"]`);
  const [pill, mark] = [await boxOf(tab), await boxOf(tab.locator("[data-tile-tab-chip]"))];
  expect(mark.x + mark.width).toBeLessThanOrEqual(pill.x + pill.width);
});
