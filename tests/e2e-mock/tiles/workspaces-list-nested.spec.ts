// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * Nested workspaces in the left nav's Workspaces list: a workspace moved into another by its ⋯
 * menu shows under its parent, after the parent's own tiles and a separator, with a roll-up while
 * the parent is collapsed; "Move to top level" puts it back, and is not offered at the top level.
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
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-workspace-row")!));

test("a workspace nests under another by the ⋯ menu, sits after the parent's tiles, and moves back to the top level @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);

  // The Name sort shows the tree; Recent stays flat.
  const sort = list.getByTestId("workspaces-sort");
  while ((await sort.innerText()).trim() !== "Name") await sort.click();

  // Two new workspaces, a parent and a child.
  const make = async () => {
    const before = await rowIds(page);
    await list.getByRole("button", { name: /^New workspace/ }).click();
    await expect.poll(async () => (await rowIds(page)).length).toBe(before.length + 1);
    return (await rowIds(page)).find((id) => !before.includes(id))!;
  };
  const parent = await make();
  const child = await make();
  const rowOf = (id: string) => list.locator(`[data-workspace-row='${id}']`);
  const nameOf = async (id: string) =>
    (await rowOf(id).locator("button[data-tree-nav]").innerText()).trim();
  const childName = await nameOf(child);

  const menuOf = async (id: string, name: string) => {
    await rowOf(id).hover();
    await rowOf(id)
      .getByRole("button", { name: `More for ${name}` })
      .click();
  };

  // A top-level workspace is not offered "Move to top level".
  await menuOf(child, childName);
  await expect(page.getByRole("menuitem", { name: "Move to top level" })).toHaveCount(0);

  // Move the child into the parent: the menu lists the workspaces, not the child itself.
  await page.getByTestId("workspace-move-into").click();
  await expect(page.locator(`[data-move-target='${child}']`)).toHaveCount(0);
  await page.locator(`[data-move-target='${parent}']`).click();

  // The move reveals the child under its parent; collapsed, the parent counts it.
  await expect(rowOf(child)).toHaveAttribute("data-depth", "1");
  await rowOf(parent)
    .getByRole("button", { name: /^Hide .*'s tiles$/ })
    .click();
  await expect(rowOf(child)).toHaveCount(0);
  await expect(rowOf(parent).locator("[data-rollup]")).toHaveText("1");

  // Expanded, the parent's own tiles come first, then a separator, then the child.
  await rowOf(parent)
    .getByRole("button", { name: /^Show .*'s tiles$/ })
    .click();
  const separator = list.locator("[data-nested-separator]");
  await expect(separator).toBeVisible();
  await expect(rowOf(child)).toBeVisible();
  await expect(rowOf(child)).toHaveAttribute("data-depth", "1");
  const box = async (loc: ReturnType<typeof rowOf>) => (await loc.boundingBox())!;
  const parentY = (await box(rowOf(parent))).y;
  const separatorY = (await box(separator)).y;
  const childY = (await box(rowOf(child))).y;
  expect(parentY).toBeLessThan(separatorY);
  expect(separatorY).toBeLessThan(childY);
  expect((await box(separator)).height).toBeLessThanOrEqual(1.5);

  // Move it back to the top level.
  await menuOf(child, childName);
  await page.getByRole("menuitem", { name: "Move to top level" }).click();
  await expect(rowOf(child)).not.toHaveAttribute("data-depth", /.+/);
  await expect(list.locator("[data-nested-separator]")).toHaveCount(0);
  await expect(rowOf(parent).locator("[data-rollup]")).toHaveCount(0);
  expect(await rowIds(page)).toContain(child);
});
