// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { mountTileHost } from "./fixtures/tile-host";
import { T1_TREE } from "./t1-actions";

/**
 * The tiles' divider over the body layer: its 9 px hit area sits on the seam above the bodies
 * that cover the seam's sides, takes nothing past that band, and follows the seam through a
 * resize and a change of the split's sizes.
 */

/** The first divider's seam centre and its hit area's box. */
async function placeOf(page: Page) {
  const seam = (await page.locator("[data-tile-divider]").first().boundingBox())!;
  const hit = (await page.locator("[data-divider-hit]").first().boundingBox())!;
  // A quarter down, clear of the right column's own divider across the middle.
  return { centre: seam.x + seam.width / 2, y: seam.y + seam.height / 4, hit };
}

/** What a pointer at (x, y) meets: the hit area, a tile body, or something else. */
const meets = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const el = document.elementFromPoint(x, y);
      if (el?.closest("[data-divider-hit]")) return "divider";
      return el?.closest("[data-tile-body]") ? "body" : (el?.tagName ?? "nothing");
    },
    [x, y] as const,
  );

test("a divider's hit area is the 9 px over its seam and follows it @p1", async ({ page }) => {
  const host = await mountTileHost(page, T1_TREE);
  const expectOnSeam = async () => {
    await expect
      .poll(async () => {
        const { centre, hit } = await placeOf(page);
        return Math.abs(hit.x + hit.width / 2 - centre) <= 0.5 && hit.width === 9;
      })
      .toBe(true);
  };
  await expectOnSeam();
  const { centre, y } = await placeOf(page);
  expect(await meets(page, centre + 3, y)).toBe("divider");
  expect(await meets(page, centre - 3, y)).toBe("divider");
  // Past the band a press is the body's.
  expect(await meets(page, centre + 6, y)).toBe("body");
  expect(await meets(page, centre - 6, y)).toBe("body");

  await host.call("width", 700);
  await host.settle();
  await expectOnSeam();
  await host.call("sizes", [], [30, 70]);
  await host.settle();
  await expectOnSeam();
});
