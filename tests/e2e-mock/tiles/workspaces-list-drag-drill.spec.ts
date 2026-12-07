// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * Moving and walking nested workspaces in the left nav's Workspaces list: a workspace is dragged
 * into another and back out, a drop onto itself or one of its own children is refused, a drill
 * scopes the list to a subtree under a trail (‹ back one level, Esc out), and ←, → and ⌘↑ walk
 * the tree.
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
  // Most of the height goes to the main slot, so the list has room for the rows to be dragged.
  await page.evaluate(() => window.__stores!.useViewerStore.getState().setTerminalSplitRatio(0.85));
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
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-workspace-row")!));

test("a workspace is dragged into another and back out, and never into itself or its own children @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const list = await openList(page);
  const sort = list.getByTestId("workspaces-sort");
  while ((await sort.innerText()).trim() !== "Name") await sort.click();

  const make = async () => {
    const before = await rowIds(page);
    await list.getByRole("button", { name: /^New workspace/ }).click();
    await expect.poll(async () => (await rowIds(page)).length).toBe(before.length + 1);
    return (await rowIds(page)).find((id) => !before.includes(id))!;
  };
  const rowOf = (id: string) => list.locator(`[data-workspace-row='${id}']`);
  const nameOf = async (id: string) =>
    (await rowOf(id).locator("button[data-tree-nav]").innerText()).trim();
  const top = await make();
  const mid = await make();
  const low = await make();
  const other = await make();

  // Into: a row dropped on the middle of another nests under it, and is shown there.
  await rowOf(mid).dragTo(rowOf(top));
  await expect(rowOf(mid)).toHaveAttribute("data-depth", "1");
  await rowOf(low).dragTo(rowOf(mid));
  await expect(rowOf(low)).toHaveAttribute("data-depth", "2");

  // Back out: dropped on the top quarter of a top-level row, it sits beside it.
  await rowOf(low).dragTo(rowOf(other), { targetPosition: { x: 40, y: 2 } });
  await expect(rowOf(low)).not.toHaveAttribute("data-depth", /.+/);
  await rowOf(low).dragTo(rowOf(mid));
  await expect(rowOf(low)).toHaveAttribute("data-depth", "2");

  // A drop onto its own grandchild gets the no-drop cursor, and moves nothing; nor does a drop onto
  // its child. (A drop onto itself is the unit tests'; the browser takes it for a click.)
  const topName = await nameOf(top);
  await rowOf(top).hover();
  await page.mouse.down();
  await rowOf(top).hover({ position: { x: 90, y: 12 } });
  await rowOf(low).hover();
  await rowOf(low).hover({ position: { x: 60, y: 14 } });
  await expect(rowOf(low)).toHaveAttribute("data-drop", "refused");
  await page.mouse.up();
  await expect(rowOf(low)).not.toHaveAttribute("data-drop", /.+/);
  for (const onto of [mid, low]) {
    await rowOf(top).dragTo(rowOf(onto));
    await expect(rowOf(top)).not.toHaveAttribute("data-depth", /.+/);
    await expect(rowOf(mid)).toHaveAttribute("data-depth", "1");
    await expect(rowOf(low)).toHaveAttribute("data-depth", "2");
  }
  expect(await nameOf(top)).toBe(topName);
});

test("drilling scopes the list to a subtree, under a trail that ‹ back and Esc leave @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const list = await openList(page);
  const sort = list.getByTestId("workspaces-sort");
  while ((await sort.innerText()).trim() !== "Name") await sort.click();

  const make = async () => {
    const before = await rowIds(page);
    await list.getByRole("button", { name: /^New workspace/ }).click();
    await expect.poll(async () => (await rowIds(page)).length).toBe(before.length + 1);
    return (await rowIds(page)).find((id) => !before.includes(id))!;
  };
  const rowOf = (id: string) => list.locator(`[data-workspace-row='${id}']`);
  const nameOf = async (id: string) =>
    (await rowOf(id).locator("button[data-tree-nav]").innerText()).trim();
  const top = await make();
  const mid = await make();
  const low = await make();
  const other = await make();
  await rowOf(mid).dragTo(rowOf(top));
  await rowOf(low).dragTo(rowOf(mid));
  const [topName, midName] = [await nameOf(top), await nameOf(mid)];
  const trail = page.getByRole("navigation", { name: "Drilled into" }).locator("visible=true");
  const drillInto = async (id: string, name: string) => {
    await rowOf(id).hover();
    await rowOf(id)
      .getByRole("button", { name: `Drill into ${name}` })
      .click();
  };

  // A row with nothing inside offers no drill.
  await rowOf(other).hover();
  await expect(rowOf(other).getByRole("button", { name: /^Drill into / })).toHaveCount(0);

  // Drilled in, the list is that workspace's subtree, and the trail names the way down.
  await drillInto(top, topName);
  await expect(rowOf(other)).toHaveCount(0);
  await expect(rowOf(top)).toBeVisible();
  await expect(rowOf(mid)).toBeVisible();
  await expect(trail).toContainText("All workspaces");
  await expect(trail).toContainText(topName);

  // Drilling on from a child adds a crumb; ‹ back goes up one level.
  await drillInto(mid, midName);
  await expect(rowOf(top)).toHaveCount(0);
  await expect(rowOf(low)).toBeVisible();
  await expect(trail).toContainText(topName);
  await expect(trail).toContainText(midName);
  await list.getByRole("button", { name: "Back" }).click();
  await expect(rowOf(top)).toBeVisible();
  await expect(rowOf(other)).toHaveCount(0);

  // Esc, with the list focused, leaves the drill whatever its depth; the tree is back whole.
  await page.keyboard.press("Escape");
  await expect(trail).toHaveCount(0);
  await expect(rowOf(other)).toBeVisible();
  await expect(rowOf(low)).toHaveAttribute("data-depth", "2");

  // ‹ back from a drill at the top level also ends at All workspaces.
  await drillInto(top, topName);
  await expect(trail).toBeVisible();
  await list.getByRole("button", { name: "Back" }).click();
  await expect(trail).toHaveCount(0);
  await expect(rowOf(other)).toBeVisible();
});

test("← goes to the parent row, → opens, and ⌘↑ jumps to the top-level workspace @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const list = await openList(page);
  const sort = list.getByTestId("workspaces-sort");
  while ((await sort.innerText()).trim() !== "Name") await sort.click();

  const make = async () => {
    const before = await rowIds(page);
    await list.getByRole("button", { name: /^New workspace/ }).click();
    await expect.poll(async () => (await rowIds(page)).length).toBe(before.length + 1);
    return (await rowIds(page)).find((id) => !before.includes(id))!;
  };
  const rowOf = (id: string) => list.locator(`[data-workspace-row='${id}']`);
  const buttonOf = (id: string) => rowOf(id).locator("button[data-tree-nav]");
  const top = await make();
  const mid = await make();
  const low = await make();
  await rowOf(mid).dragTo(rowOf(top));
  await rowOf(low).dragTo(rowOf(mid));
  await expect(rowOf(low)).toHaveAttribute("data-depth", "2");

  // ← on a closed child is its parent.
  await buttonOf(low).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(buttonOf(mid)).toBeFocused();
  // On an open one it closes the row first, then the next ← goes up.
  await page.keyboard.press("ArrowLeft");
  await expect(rowOf(low)).toHaveCount(0);
  await expect(buttonOf(mid)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(buttonOf(top)).toBeFocused();
  // → opens it again.
  await buttonOf(mid).focus();
  await page.keyboard.press("ArrowRight");
  await expect(rowOf(low)).toBeVisible();
  // ⌘↑ goes to the top-level ancestor from anywhere in the list.
  await buttonOf(low).focus();
  await page.keyboard.press("Meta+ArrowUp");
  await expect(buttonOf(top)).toBeFocused();

  // ⌘↓ on a row with workspaces inside drills into it.
  await buttonOf(mid).focus();
  await page.keyboard.press("Meta+ArrowDown");
  await expect(
    page.getByRole("navigation", { name: "Drilled into" }).locator("visible=true"),
  ).toBeVisible();
});
