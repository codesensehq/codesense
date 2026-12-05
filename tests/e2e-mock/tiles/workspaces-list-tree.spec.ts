// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * The left nav's Workspaces list with tiles and the main workspace slot on: Recent puts a
 * workspace you just used at the top once the pointer leaves the list; a workspace expands to its
 * tile groups and their tiles; the search finds a tile inside a collapsed workspace.
 */

const ORG = "abacus/labs";
const TEAM = "riverside";
const RIVERSIDE = `${ORG}:${TEAM}`;

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

async function openList(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).not.toMatch(/undefined|null/);
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [ORG, TEAM] as const,
  );
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(RIVERSIDE);
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

const rowIds = (page: Page) =>
  page
    .getByTestId("workspaces-list")
    .locator("visible=true")
    .locator("[data-workspace-row]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-workspace-row")));

test("Recent puts the workspace you just used at the top, after the pointer leaves @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);
  await expect.poll(async () => (await rowIds(page)).length).toBeGreaterThan(1);
  const before = await rowIds(page);
  const last = before[before.length - 1]!;
  expect(last).not.toBe("none");
  const row = list.locator(`[data-workspace-row='${last}']`);
  await row.locator("button[aria-current], button:not([aria-label])").first().click();
  // The pointer is still over the list, so the rows hold their place.
  expect((await rowIds(page)).at(-1)).toBe(last);
  await page.mouse.move(900, 400);
  await expect.poll(async () => (await rowIds(page))[0]).toBe(last);
});

test("a workspace expands to its tile groups and tiles, and the search finds a tile @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);
  const active = await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
    RIVERSIDE,
  );
  // A file tile in the active workspace.
  await page.evaluate(
    (teamKey) =>
      window.__stores!.useViewerStore.getState().openFile(teamKey, "", "/mock/lantern-notes.md"),
    RIVERSIDE,
  );
  const row = list.locator(`[data-workspace-row='${active}']`);
  await row.getByRole("button", { name: /^Show .*'s tiles$/ }).click();
  const group = list.locator("[data-tile-group]").first();
  await expect(group).toBeVisible();
  await group.click();
  await expect(list.locator("[data-tile-row]").first()).toBeVisible();
  const tile = await list.locator("[data-tile-row]").first().innerText();
  // Collapsed again, a search for the tile still shows it under its workspace.
  await row.getByRole("button", { name: /^Hide .*'s tiles$/ }).click();
  await expect(list.locator("[data-tile-row]")).toHaveCount(0);
  await list.getByRole("searchbox", { name: "Find a workspace" }).fill(tile.trim());
  await expect(list.locator("[data-tile-row]").first()).toBeVisible();
  await list.getByRole("searchbox", { name: "Find a workspace" }).press("Escape");
  await expect(list.locator("[data-tile-row]")).toHaveCount(0);
});

test("clicking a tile in the list focuses it, and marks it and its workspace @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);
  await page.evaluate(
    (teamKey) =>
      window.__stores!.useViewerStore.getState().openFile(teamKey, "", "/mock/lantern-notes.md"),
    RIVERSIDE,
  );
  const active = await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
    RIVERSIDE,
  );
  const row = list.locator(`[data-workspace-row='${active}']`);
  await row.getByRole("button", { name: /^Show .*'s tiles$/ }).click();
  await list.locator("[data-tile-group]").first().click();
  const tile = list.locator("[data-tile-row]").first();
  await tile.click();
  await expect(tile).toHaveAttribute("data-focused", "true");
  // The workspace holding focus carries the accent bar.
  await expect(row).toHaveClass(/border-l-2/);
  // ↑ moves from the tile to its group's row.
  await tile.focus();
  await expect(tile).toBeFocused();
  await tile.press("ArrowUp");
  await expect(list.locator("[data-tile-group]").first()).toBeFocused();
});
