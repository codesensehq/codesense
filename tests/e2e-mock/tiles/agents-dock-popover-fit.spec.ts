// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "../../support/quarantine-playwright";

/**
 * The Agents dock's Filter and arrange menu fits the window wherever the bottom slot's edge leaves
 * the find field: it opens toward the side with more room, out of the dock's clipping, and every
 * choice in it can be clicked. With too little room either way, its long section scrolls (Teams
 * with tiles off, Show with tiles on) and Arrange stays in view. It runs in the mock backend's
 * two-team world (`?agents=teams`), with tiles on and off. The short window is per mode: with
 * tiles off, Teams keeps at least 72px and Show and Arrange stay whole, so it is taller. Shorter
 * still, the whole menu scrolls inside the window.
 */

const MODES = [
  { name: "tiles on", url: "/?tiles=on&agents=teams", scrolls: "Show", short: 420 },
  { name: "tiles off", url: "/?agents=teams", scrolls: "Teams", short: 560 },
] as const;

const menu = (page: Page) => page.getByRole("dialog", { name: "Filter and arrange agents" });
const byManager = (page: Page) =>
  menu(page).getByRole("radio", { name: "By manager", exact: true });

/** Steps the bottom slot's edge with its arrow keys until the slot is `percent` of the height. */
async function slotTo(page: Page, percent: number) {
  const edge = page.getByRole("separator", { name: "Resize terminal" });
  await edge.focus();
  for (let step = 0; step < 50; step += 1) {
    const now = Number(await edge.getAttribute("aria-valuenow"));
    if (now === percent) return;
    await edge.press(now > percent ? "ArrowDown" : "ArrowUp");
  }
  await expect(edge).toHaveAttribute("aria-valuenow", String(percent));
}

async function openMenu(page: Page) {
  await page.getByTestId("agents-filter-field").hover();
  await page.getByRole("button", { name: "Filter and arrange", exact: true }).click();
  await expect(menu(page)).toBeVisible();
}

/** Whether a click at the centre of `target` lands on it: nothing clips or covers it. */
async function hitTestable(target: Locator) {
  return target.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && el.contains(hit);
  });
}

async function insideViewport(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const view = page.viewportSize()!;
  return (
    box.y >= 0 && box.x >= 0 && box.y + box.height <= view.height && box.x + box.width <= view.width
  );
}

for (const mode of MODES) {
  test.describe(`with ${mode.name}`, () => {
    test(`the menu fits and By manager takes a click at a short slot @p0`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(mode.url);
      await expect(page.locator(".ag-row:not(.ag-ghost)").first()).toBeVisible();
      await slotTo(page, 40);
      await openMenu(page);

      expect(await insideViewport(page, menu(page))).toBe(true);
      expect(await hitTestable(byManager(page))).toBe(true);
      await byManager(page).click();
      await expect(byManager(page)).toHaveAttribute("aria-checked", "true");
    });

    test(`in a short window, ${mode.scrolls} scrolls and Arrange stays in reach @p0`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: mode.short });
      await page.goto(mode.url);
      await expect(page.locator(".ag-row:not(.ag-ghost)").first()).toBeVisible();
      await openMenu(page);

      expect(await insideViewport(page, menu(page))).toBe(true);
      const region = menu(page).getByTestId("agents-filter-scroll");
      await expect(region).toHaveAttribute("data-section", mode.scrolls);
      const scrolled = await region.evaluate((el) => {
        const before = el.scrollTop;
        el.scrollTop = el.scrollHeight;
        return el.scrollHeight > el.clientHeight && el.scrollTop > before;
      });
      expect(scrolled).toBe(true);
      expect(await hitTestable(byManager(page))).toBe(true);
    });

    test(`a window resized while the menu is open places it again @p0`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(mode.url);
      await expect(page.locator(".ag-row:not(.ag-ghost)").first()).toBeVisible();
      await slotTo(page, 40);
      await openMenu(page);

      await page.setViewportSize({ width: 1280, height: 560 });
      await expect.poll(() => insideViewport(page, menu(page))).toBe(true);
      await expect.poll(() => hitTestable(byManager(page))).toBe(true);
    });

    test(`dragging the slot's edge while the menu is open places it again or closes it @p0`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(mode.url);
      await expect(page.locator(".ag-row:not(.ag-ghost)").first()).toBeVisible();
      await openMenu(page);

      const edge = (await page.getByRole("separator", { name: "Resize terminal" }).boundingBox())!;
      const x = edge.x + edge.width / 2;
      await page.mouse.move(x, edge.y + edge.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, 420, { steps: 6 });
      await page.mouse.up();

      if (await menu(page).isVisible()) {
        expect(await insideViewport(page, menu(page))).toBe(true);
        expect(await hitTestable(byManager(page))).toBe(true);
      }
    });

    test(`the menu keeps its keys: Escape closes it and gives focus back @p0`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(mode.url);
      await expect(page.locator(".ag-row:not(.ag-ghost)").first()).toBeVisible();
      await slotTo(page, 40);
      await openMenu(page);

      const button = page.getByRole("button", { name: "Filter and arrange", exact: true });
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(menu(page)).toBeHidden();
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await expect(button).toBeFocused();
    });
  });
}

test(`with tiles off, in a window too short for its pinned rows, the whole menu scrolls @p0`, async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.goto("/?agents=teams");
  await expect(page.locator(".ag-row:not(.ag-ghost)").first()).toBeVisible();
  await openMenu(page);

  expect(await insideViewport(page, menu(page))).toBe(true);
  const scrolls = await menu(page).evaluate((el) => el.scrollHeight > el.clientHeight);
  expect(scrolls).toBe(true);
  await byManager(page).scrollIntoViewIfNeeded();
  expect(await insideViewport(page, menu(page))).toBe(true);
  expect(await hitTestable(byManager(page))).toBe(true);
  await byManager(page).click();
  await expect(byManager(page)).toHaveAttribute("aria-checked", "true");
});
