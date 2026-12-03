// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { leaf, mountTileHost, split } from "./fixtures/tile-host";

/**
 * Resizing is direct: a divider dragged by the pointer moves the seam, so the tile on one side
 * grows by what the other gives, and a double-click on it evens its two sides out.
 */

type Box = { x: number; y: number; width: number; height: number };
const boxes = async (page: Page, keys: readonly string[]): Promise<Box[]> => {
  const out: Box[] = [];
  for (const key of keys)
    out.push((await page.locator(`[data-tile-body="${key}"]`).boundingBox())!);
  return out;
};
/** The split's stored shares, as whole percentages. */
const shares = (page: Page) =>
  page.evaluate(() => {
    const tree = (
      window as unknown as { __tileHost: { tree: () => { sizes?: number[] } } }
    ).__tileHost.tree();
    return (tree.sizes ?? []).map((n) => Math.round(n));
  });

test("a divider dragged resizes both sides; double-clicked, it evens them @p1", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const host = await mountTileHost(page, split("row", [leaf("ws-a"), leaf("ws-b")]));
  await host.settle();
  const [a0, b0] = await boxes(page, ["ws-a", "ws-b"]);
  expect(Math.abs(a0.width - b0.width)).toBeLessThanOrEqual(2);
  expect(await shares(page)).toEqual([50, 50]);

  // Dragged 150 px right: the left tile grows by what the right one gives.
  await host.dragDivider(0, 150);
  await expect
    .poll(async () => {
      const [a, b] = await boxes(page, ["ws-a", "ws-b"]);
      return { grew: a.width - a0.width, gave: b0.width - b.width, same: a.x === a0.x };
    })
    .toEqual({ grew: expect.closeTo(150, -1), gave: expect.closeTo(150, -1), same: true });
  const [a1] = await boxes(page, ["ws-a", "ws-b"]);
  expect(a1.width).toBeGreaterThan(a0.width + 100);
  const [left, right] = await shares(page);
  expect(left).toBeGreaterThan(55);
  expect(left + right).toBe(100);

  // Double-clicked on its hit area: the pair is even again.
  const hit = (await page.locator("[data-divider-hit]").first().boundingBox())!;
  await page.mouse.dblclick(hit.x + hit.width / 2, hit.y + hit.height / 4);
  await expect
    .poll(async () => {
      const [a, b] = await boxes(page, ["ws-a", "ws-b"]);
      return Math.abs(a.width - b.width) <= 2;
    })
    .toBe(true);
  await expect.poll(() => shares(page)).toEqual([50, 50]);
});
