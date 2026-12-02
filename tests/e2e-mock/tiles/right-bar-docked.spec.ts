// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { leaf, mountTileHost, split } from "./fixtures/tile-host";
import { PIN_KEY } from "./t1-actions";

/**
 * A pin shows in the right bar docked beside the tiles: the tiles narrow by the bar's width, and
 * the pin's body is drawn in the bar's place from the same layer as the tiles, so it never
 * remounts. Closing the bar gives the tiles their width back.
 */

/** The tiles' host width and the bar's box. */
const widths = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector("[data-tile-host]")!.getBoundingClientRect();
    const bar = document.querySelector('[data-testid="right-bar"]')?.getBoundingClientRect();
    return { host: host.width, bar: bar ? [bar.x, bar.width] : null };
  });

/** The pin body's left edge and width. */
const bodyBox = (page: Page, key: string) =>
  page.evaluate((key) => {
    const r = document.querySelector(`[data-tile-body="${key}"]`)!.getBoundingClientRect();
    return [r.x, r.width];
  }, key);

test("a pin docks beside the tiles, narrowing them by the bar's width, on one body @p0", async ({
  page,
}) => {
  const host = await mountTileHost(page, split("row", [leaf("ws-a"), leaf("ws-b")]), [PIN_KEY]);
  await host.call("pin", PIN_KEY);
  await host.call("openPin", PIN_KEY);
  await host.loaded(PIN_KEY);
  await host.call("closePin");
  await host.settle();
  const instance = await host.instanceOf(PIN_KEY);
  const before = await widths(page);
  expect(before.bar).toBeNull();
  const changes = await host.watch();
  const pin = page.getByRole("button", { name: /^Notes, pinned/ });

  await pin.click();
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "true");
  await expect(pin).toHaveAccessibleName("Notes, pinned, open");
  await host.settle();
  const docked = await widths(page);
  expect(docked.bar).not.toBeNull();
  const [barX, barWidth] = docked.bar!;
  expect(docked.host).toBeCloseTo(before.host - barWidth, 0);
  expect(await bodyBox(page, PIN_KEY)).toEqual([barX, barWidth]);

  await pin.click();
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "false");
  await host.settle();
  expect((await widths(page)).host).toBeCloseTo(before.host, 0);
  expect(await changes.take()).toEqual({ added: [], removed: [] });
  expect(await host.instanceOf(PIN_KEY)).toBe(instance);
  expect(await host.counts(PIN_KEY)).toMatchObject({ inFrame: 1, stored: 1 });
});
