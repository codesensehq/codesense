// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { leaf, mountTileHost, split } from "./fixtures/tile-host";

/**
 * With Reduce Motion on, a tile that moves or folds to a rail cuts to its new place: no CSS
 * transition or animation runs in the host while it does.
 */

/** Counts every transition and animation that starts in the tile host from now on. */
const watchMotion = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { tileMotion: string[] };
    w.tileMotion = [];
    for (const type of ["transitionrun", "animationstart"])
      document.addEventListener(
        type,
        (event) => {
          const target = event.target as Element;
          if (target.closest?.("[data-tile-host]"))
            w.tileMotion.push(`${type} ${target.tagName} ${target.className}`);
        },
        true,
      );
  });
const motion = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector("[data-tile-host]");
    const running = document
      .getAnimations()
      .filter((a) => {
        const target = (a.effect as KeyframeEffect | null)?.target;
        return !!target && !!host?.contains(target);
      })
      .map((a) => `running ${(a.effect as KeyframeEffect).target?.tagName}`);
    return [...(window as unknown as { tileMotion: string[] }).tileMotion, ...running];
  });

test("with Reduce Motion on, a tile moves and folds without a transition @p1", async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  const host = await mountTileHost(page, split("row", [leaf("ws-a"), leaf("ws-b"), leaf("ws-c")]));
  await host.settle();
  await watchMotion(page);

  // A fold: past the floor the smallest tile folds to a rail.
  await host.call("floor", true);
  await host.call("width", 600);
  await expect(page.locator("[data-tile-rail]").first()).toBeVisible();
  expect(await motion(page)).toEqual([]);
  // Unfolded by widening, it cuts back.
  await host.call("width", 1000);
  await expect(page.locator("[data-tile-rail]")).toHaveCount(0);
  expect(await motion(page)).toEqual([]);
  await host.call("floor", false);

  // A move: ws-a goes below ws-b.
  const before = await host.body("ws-a").boundingBox();
  await host.call("move", "ws-a", "ws-b", "column", "after");
  // The next frame already shows it at its new place.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const after = await host.body("ws-a").boundingBox();
  expect(after).not.toEqual(before);
  expect(await motion(page)).toEqual([]);
  await host.settle();
  expect(await host.body("ws-a").boundingBox()).toEqual(after);
});
