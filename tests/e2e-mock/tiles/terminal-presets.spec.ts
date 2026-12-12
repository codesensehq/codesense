// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * With tiles on a workspace tile's tab bar shows one terminal at a time, so the terminal layout
 * picker is the way to see a workspace's terminals side by side: it shows for a workspace with
 * several terminals and no grid, and each preset draws every terminal as a pane laid out that way.
 */

/** The active workspace's terminal ids and its host grid's preset and cells. */
const activeGrid = (page: Page) =>
  page.evaluate(() => {
    const { activeOrgSlug, activeTeamName } = window.__stores!.useOrgStore.getState();
    const teamKey = `${activeOrgSlug}:${activeTeamName}`;
    const s = window.__stores!.useViewerStore.getState();
    const active = s.activeWorkspace[teamKey] as string;
    const layout = Object.entries(
      s.terminalLayout.byKey as Record<
        string,
        { tabs: { id: string }[]; grid: { paned: string[]; preset: string } }
      >,
    ).find(([key]) => key.endsWith(`|${active}`))?.[1];
    return {
      active,
      tabs: layout?.tabs.map((t) => t.id) ?? [],
      paned: layout?.grid.paned ?? [],
      preset: layout?.grid.preset,
    };
  });

test("the picker shows for a workspace's terminals, and each preset draws them all as panes @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stores?.useViewerStore.getState();
          return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
  const { active, tabs } = await activeGrid(page);
  expect(tabs.length).toBeGreaterThan(1);
  const tile = page.locator(`[data-tile-frame="${active}"]`);
  const shown = tile.locator("[data-focus-pane]:visible");
  await expect(shown).toHaveCount(1);

  const picker = page.getByTestId("cli-chrome-layout");
  await expect(picker).toBeVisible();
  await expect(picker).toHaveAttribute("data-target", "tabs");
  for (const preset of ["rows", "grid", "columns"] as const) {
    await picker.click();
    // The pointer rests on the picker after the click, so its shortcut tooltip opens over the
    // menu: move it off and let the tooltip close before choosing.
    await page.mouse.move(0, 0);
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);
    await page.getByTestId(`cli-chrome-layout-${preset}`).click();
    await expect.poll(async () => (await activeGrid(page)).preset).toBe(preset);
    expect((await activeGrid(page)).paned).toEqual(tabs);
    await expect(shown).toHaveCount(tabs.length);
    await page.keyboard.press("Escape");
  }
});
