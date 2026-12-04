// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

/**
 * The right slot (`tilesRightSlot` on): beside main in the upper row, with the bottom under both.
 * At rest it is its label in a 30px column; a pick from it shows that workspace there at its kept
 * width, through the same tile host as main, where a tile added to a tile makes a tab group. ⌘J
 * hides it to its edge and back, and a narrow window then a wide one leaves its width as it was.
 * Right passes axe at rest, with its picker open and bound.
 */

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => localStorage.setItem("mock.tilesRightSlot", "on"));
});

const TEAM_KEY = "acme/widgets:default";

const column = (page: Page) => page.getByTestId("right-slot-column");
const label = (page: Page) => column(page).getByRole("button", { name: /^Right slot: / });
const expand = (page: Page) => page.getByRole("button", { name: /^Expand right area/ });
const width = async (page: Page) => (await column(page).boundingBox())?.width ?? 0;

async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  // Hidden, right is only its edge, the way back.
  const edge = expand(page).or(label(page));
  await expect(edge).toBeVisible();
  if (await expand(page).isVisible()) await expand(page).click();
  await expect(label(page)).toBeVisible();
}

/** Picks the first workspace the picker offers (the bottom's own is offered disabled). */
async function pickFirst(page: Page) {
  await label(page).click();
  const option = page
    .getByRole("listbox")
    .locator("[role=option]:not([aria-disabled=true])")
    .first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(label(page)).toHaveAccessibleName(/Change workspace$/);
}

test("at rest it is its label in a 30px column, and a pick shows the workspace at its width", async ({
  page,
}) => {
  await open(page);
  await expect(label(page)).toHaveAccessibleName("Right slot: no workspace. Pick a workspace");
  expect(Math.round(await width(page))).toBe(30);
  await expect(page.getByTestId("right-slot-edge")).toHaveCount(0);

  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  await expect(page.getByTestId("right-slot-edge")).toBeVisible();
  await expect(column(page).locator("[data-tile-host]").first()).toBeVisible();
});

test("in right, + opens a terminal and a notes tile added to it makes a tab group; main's tree is unchanged", async ({
  page,
}) => {
  await open(page);
  await pickFirst(page);
  const main = () =>
    page.evaluate(() =>
      JSON.stringify(window.__stores!.useViewerStore.getState().foregroundLayout),
    );
  const mainBefore = await main();

  // The workspace's tile: its + opens a terminal in it, as main's does.
  await column(page).getByRole("button", { name: "New tab", exact: true }).click();
  const terminal = column(page).getByRole("tab", { name: /Terminal/ });
  await expect(terminal).toBeVisible();

  // A notes tile opened into right's tree, through the one open path, joins it as a tab.
  await page.evaluate(
    async ([actions, kinds, areas]) => {
      const { openKeyInTiles } = await import(/* @vite-ignore */ actions);
      const { tileKeyOf } = await import(/* @vite-ignore */ kinds);
      const { useSlotAreas } = await import(/* @vite-ignore */ areas);
      openKeyInTiles(useSlotAreas.getState().bindings.right, tileKeyOf({ kind: "notes" }));
    },
    [
      "/src/features/viewer/lib/tile-key-actions.ts",
      "/src/shared/tiling/tile-kinds.ts",
      "/src/features/shell/slots/slot-areas.ts",
    ] as const,
  );
  const group = column(page)
    .getByRole("tablist")
    .filter({ has: page.getByRole("tab", { name: /Terminal/ }) });
  await expect(group.getByRole("tab", { name: /Notes/ })).toBeVisible();
  await expect(group.getByRole("tab")).toHaveCount(2);
  expect(await main()).toBe(mainBefore);
});

test("⌘J hides right to its edge and brings it back at the same width", async ({ page }) => {
  await open(page);
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const before = await width(page);

  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Meta+j");
  await expect(column(page)).toBeHidden();
  await expect(expand(page)).toBeVisible();

  await page.keyboard.press("Meta+j");
  await expect(column(page)).toBeVisible();
  await expect.poll(() => width(page)).toBe(before);
});

test("a narrow window, then a wide one, leaves right's width as it was", async ({ page }) => {
  await open(page);
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const before = await width(page);
  const ratio = await page.evaluate(
    () => window.__stores!.useViewerStore.getState().rightPaneRatio,
  );

  await page.setViewportSize({ width: 900, height: 950 });
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  await page.setViewportSize({ width: 1600, height: 950 });
  await expect.poll(() => width(page)).toBe(before);
  expect(await page.evaluate(() => window.__stores!.useViewerStore.getState().rightPaneRatio)).toBe(
    ratio,
  );
});

test("right passes axe at rest, with its picker open, and bound", async ({ page }) => {
  await open(page);
  const scan = async (selector: string) => {
    const axe = await new AxeBuilder({ page })
      .include(selector)
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    return axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`);
  };
  expect(await scan("[data-testid=right-slot-column]")).toEqual([]);
  await label(page).click();
  const picker = page.locator("[data-slot-label-picker]");
  await expect(picker).toBeVisible();
  // Mid-fade it reads as low contrast: scan once its fade-in is done.
  await picker.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished));
  });
  expect(await scan("[data-slot-label-picker]")).toEqual([]);
  await page.keyboard.press("Escape");
  await pickFirst(page);
  expect(await scan("[data-testid=right-slot-column]")).toEqual([]);
});
