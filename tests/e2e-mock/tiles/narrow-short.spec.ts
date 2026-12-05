// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { leaf, mountTileHost, split } from "./fixtures/tile-host";

/**
 * A tile through its narrow and short forms and back, laid out by the engine: its body reads XS
 * at 300 px wide and short at 340 px tall, returns to full on the same body node, and its frame
 * loads once. Its tab bar folds what does not fit into +N and passes axe; past the 250 px floor
 * the smallest tile folds to a rail, stays mounted, and its rail unfolds it. The nav never folds
 * for the tiles.
 */

const TREE = split("row", [leaf("ws-a"), leaf("ws-b")]);
const TABS = ["ws-a", "ws-a2", "ws-a3"];
const TALL = { width: 1280, height: 800 };

test("a tile goes narrow, short and back on one body node, its frame loaded once @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize(TALL);
  const host = await mountTileHost(page, TREE, TABS.slice(1), { bars: true });
  await host.call("tabs", "ws-a", TABS, "ws-a");
  await host.settle();
  const changes = await host.watch();
  const instance = await host.instanceOf("ws-a");
  const size = () => host.body("ws-a").locator("[data-size]").getAttribute("data-size");

  // The harness host is 1000 px less its 192 px nav: 37% of it is about 299 px.
  await host.call("sizes", [], [37, 63]);
  await expect.poll(size).toBe("xs");
  const bar = page.locator('[data-tile-frame="ws-a"] [data-testid="tile-tab-bar"]');
  // The bar measures its tabs: the two that fit show, and the third folds into +N.
  await expect(bar.getByRole("tab")).toHaveCount(2);
  await expect(bar.getByRole("button", { name: "1 more tabs" })).toBeVisible();
  const axe = await new AxeBuilder({ page })
    .include('[data-tile-frame="ws-a"] [data-testid="tile-tab-bar"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(axe.violations).toEqual([]);

  await page.setViewportSize({ width: TALL.width, height: 340 });
  await expect.poll(size).toBe("xs short");
  await host.call("sizes", [], [50, 50]);
  await expect.poll(size).toBe("short");

  await page.setViewportSize(TALL);
  await expect.poll(size).toBe("full");
  await expect(bar.getByRole("tab")).toHaveCount(TABS.length);

  await host.settle();
  expect((await changes.take()).removed).toEqual([]);
  expect(await host.instanceOf("ws-a")).toBe(instance);
  expect(await host.counts("ws-a")).toMatchObject({ inFrame: 1, stored: 1 });
});

test("past the floor the smallest tile folds to a rail, stays mounted and unfolds @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize(TALL);
  const host = await mountTileHost(page, split("row", [leaf("ws-a"), leaf("ws-b"), leaf("ws-c")]));
  const changes = await host.watch();
  const instance = await host.instanceOf("ws-a");
  const stored = await host.call("tree");
  await host.call("floor", true);

  // 600 px less the 192 px nav: three tiles get 136 px each. The nav stays; tiles fold instead.
  await host.call("width", 600);
  await expect(page.getByTestId("harness-nav")).toBeVisible();
  const rail = page.locator('[data-tile-rail="ws-a"]');
  await expect(rail).toBeVisible();
  await expect(rail).toHaveAccessibleName("Unfold docs/plans/ws-a.md");
  await expect(host.body("ws-a")).toBeHidden();

  // The app lays the host over the page in a layer that takes no input; the rail opts back in,
  // so a real click still reaches it.
  await page.locator("[data-tile-host]").evaluate((host) => {
    host.parentElement!.style.pointerEvents = "none";
  });
  expect(await rail.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("auto");

  // Unfolded in a window still too narrow, it stays open and the next smallest folds instead.
  await rail.click();
  await expect(rail).toHaveCount(0);
  await expect(page.locator('[data-tile-rail="ws-b"]')).toBeVisible();
  // The floor and the unfold are drawn only: the stored tree is never rewritten.
  expect(await host.call("tree")).toEqual(stored);

  // Widening gives every tile back, and the nav was never touched.
  await host.call("width", 1000);
  await expect(page.locator("[data-tile-rail]")).toHaveCount(0);
  await expect(page.getByTestId("harness-nav")).toBeVisible();

  await host.settle();
  expect((await changes.take()).removed).toEqual([]);
  expect(await host.instanceOf("ws-a")).toBe(instance);
  expect(await host.counts("ws-a")).toMatchObject({ inFrame: 1, stored: 1 });
});
