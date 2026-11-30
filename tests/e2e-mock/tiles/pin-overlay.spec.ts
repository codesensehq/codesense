// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { leaf, mountTileHost, split } from "./fixtures/tile-host";
import { PIN_KEY } from "./t1-actions";

/**
 * A pin opens as the host's overlay rect over the right of the tiles: its body never moves in the
 * page and no tile is pushed. While it shows it is visible and takes the pointer; Esc or a click
 * outside collapses it, and focus goes back to the pin or the tile that had it.
 */

const TILES = ["ws-a", "ws-b"];

/** Each tile's box, by key. */
const boxes = (page: Page) =>
  page.evaluate((keys) => {
    const out: Record<string, number[]> = {};
    for (const key of keys) {
      const r = document.querySelector(`[data-tile-body="${key}"]`)!.getBoundingClientRect();
      out[key] = [r.x, r.y, r.width, r.height];
    }
    return out;
  }, TILES);

/** The tile body under the centre of `key`'s body, and that body's computed style. */
const hitAtCentre = (page: Page, key: string) =>
  page.evaluate((key) => {
    const body = document.querySelector<HTMLElement>(`[data-tile-body="${key}"]`)!;
    const r = body.getBoundingClientRect();
    const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const style = getComputedStyle(body);
    return {
      hit: el?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody ?? null,
      visibility: style.visibility,
      pointerEvents: style.pointerEvents,
    };
  }, key);

/** Where focus is: inside a tile body (its key), on a pin (its name), or elsewhere. */
const focusAt = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
    if (body) return `body:${body}`;
    const pin = active?.closest<HTMLElement>("[data-pin]")?.dataset.pin;
    return pin ? `pin:${pin}` : "elsewhere";
  });

async function mountWithPin(page: Page) {
  const host = await mountTileHost(page, split("row", [leaf("ws-a"), leaf("ws-b")]), [PIN_KEY]);
  await host.call("pin", PIN_KEY);
  await host.call("openPin", PIN_KEY);
  await host.loaded(PIN_KEY);
  await host.call("closePin");
  await host.settle();
  return host;
}

test("a pin's overlay opens over the tiles and collapses, moving no body @p0", async ({ page }) => {
  const host = await mountWithPin(page);
  const instance = await host.instanceOf(PIN_KEY);
  const before = await boxes(page);
  const changes = await host.watch();
  const pin = page.getByRole("button", { name: /^Notes, pinned/ });

  await pin.click();
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "true");
  await expect(pin).toHaveAccessibleName("Notes, pinned, open");
  await host.settle();
  expect(await hitAtCentre(page, PIN_KEY)).toEqual({
    hit: PIN_KEY,
    visibility: "visible",
    pointerEvents: expect.not.stringMatching(/^none$/),
  });
  expect(await focusAt(page)).toBe(`body:${PIN_KEY}`);
  expect(await boxes(page)).toEqual(before);

  await page.keyboard.press("Escape");
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "false");
  await expect(pin).toHaveAccessibleName("Notes, pinned");
  expect(await focusAt(page)).toBe(`pin:${PIN_KEY}`);

  await host.settle();
  expect(await changes.take()).toEqual({ added: [], removed: [] });
  expect(await host.instanceOf(PIN_KEY)).toBe(instance);
  expect(await host.counts(PIN_KEY)).toMatchObject({ inFrame: 1, stored: 1 });
  expect(await boxes(page)).toEqual(before);
});

test("a click outside collapses the overlay; focus goes back to the tile that had it @p1", async ({
  page,
}) => {
  const host = await mountWithPin(page);
  const changes = await host.watch();

  // Opened from a tile (⌘J's path): focus goes back there on Esc.
  await host.body("ws-a").locator("iframe").focus();
  expect(await focusAt(page)).toBe("body:ws-a");
  await host.call("openPin", PIN_KEY);
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "true");
  expect(await focusAt(page)).toBe(`body:${PIN_KEY}`);
  await page.keyboard.press("Escape");
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "false");
  expect(await focusAt(page)).toBe("body:ws-a");

  // A click outside the overlay, on a tile it does not cover, collapses it.
  await page.getByRole("button", { name: /^Notes, pinned/ }).click();
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "true");
  const a = (await host.body("ws-a").boundingBox())!;
  await page.mouse.click(a.x + 20, a.y + a.height / 2);
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "false");

  await host.settle();
  expect(await changes.take()).toEqual({ added: [], removed: [] });
});

test("Esc pressed inside the overlay's frame collapses it, and focus goes back to the pin @p1", async ({
  page,
}) => {
  const host = await mountWithPin(page);
  const pin = page.getByRole("button", { name: /^Notes, pinned/ });

  await pin.click();
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "true");
  // Focus inside the frame: the key goes to the frame's page, never to this one.
  await host.body(PIN_KEY).frameLocator("iframe").locator("body").click();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "true");

  await page.keyboard.press("Escape");
  await expect(host.body(PIN_KEY)).toHaveAttribute("data-tile-shown", "false");
  await expect(pin).toHaveAccessibleName("Notes, pinned");
  expect(await focusAt(page)).toBe(`pin:${PIN_KEY}`);
});
