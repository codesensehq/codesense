// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * The workspace header's breadcrumb. A nested workspace shows `Checkout › Payments › Card form`; a
 * crumb opens its workspace and the current one is a label; ↑ opens the parent and is greyed at the
 * top level; ▾ lists the siblings with the workspace you came from first, marked "back"; and a
 * narrow header folds the middle crumbs into "…".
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

const rowIds = (page: Page) =>
  page
    .getByTestId("workspaces-list")
    .locator("visible=true")
    .locator("[data-workspace-row]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-workspace-row")!));

/** Opens the list on the Name sort and makes `count` new workspaces; returns their ids. */
async function makeWorkspaces(page: Page, count: number) {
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
  const sort = list.getByTestId("workspaces-sort");
  while ((await sort.innerText()).trim() !== "Name") await sort.click();
  const ids: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const before = await rowIds(page);
    await list.getByRole("button", { name: /^New workspace/ }).click();
    await expect.poll(async () => (await rowIds(page)).length).toBe(before.length + 1);
    ids.push((await rowIds(page)).find((id) => !before.includes(id))!);
  }
  const nameOf = async (id: string) =>
    (await list.locator(`[data-workspace-row='${id}'] button[data-tree-nav]`).innerText()).trim();
  const names = await Promise.all(ids.map(nameOf));
  return { list, ids, names };
}

/** Places workspaces: `placement` maps a child id to its parent id. */
const place = (page: Page, placement: Record<string, string>) =>
  page.evaluate(
    ([repo, parents]) =>
      window.__stores!.useViewerStore.getState().setWorkspaceParents(repo, parents),
    [ORG, placement] as const,
  );

const activeId = (page: Page) =>
  page.evaluate(
    (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team],
    RIVERSIDE,
  );

/** The header in workspace `id`'s own tile: every nested workspace's tile draws one. */
const headerOf = (page: Page, id: string) =>
  page.locator(`[data-tile-frame="${id}"]`).getByTestId("workspace-header");

const open = (page: Page, id: string) =>
  page.evaluate(
    ([team, ws]) => window.__stores!.useViewerStore.getState().switchWorkspace(team, ws),
    [RIVERSIDE, id] as const,
  );

test("a 3-level nest shows its crumbs, a crumb opens its workspace, and ↑ opens the parent @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { ids, names } = await makeWorkspaces(page, 3);
  const [top, mid, leaf] = ids;
  await place(page, { [mid]: top, [leaf]: mid });
  await open(page, leaf);

  const header = headerOf(page, leaf);
  const crumbs = header.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs).toBeVisible();
  await expect(crumbs.locator("li")).toHaveCount(3);
  await expect(crumbs.locator("[data-crumb]")).toHaveText([names[0], names[1]]);
  const current = crumbs.locator("[aria-current='page']");
  await expect(current).toHaveText(names[2]);
  // The current one is a label, not a button.
  await expect(crumbs.getByRole("button", { name: names[2] })).toHaveCount(0);

  // A crumb opens its workspace; the parent itself, not a child.
  await crumbs.locator(`[data-crumb='${mid}']`).click();
  await expect.poll(() => activeId(page)).toBe(mid);
  await expect(headerOf(page, mid).locator("[aria-current='page']")).toHaveText(names[1]);

  // ↑ opens the parent, and is greyed once the workspace is at the top level.
  const up = headerOf(page, mid).getByTestId("workspace-breadcrumb-up");
  await expect(up).toBeEnabled();
  await up.click();
  await expect.poll(() => activeId(page)).toBe(top);
  const topHeader = headerOf(page, top);
  await expect(topHeader.locator("[aria-current='page']")).toHaveText(names[0]);
  await expect(topHeader.getByTestId("workspace-breadcrumb-up")).toBeDisabled();
  // A top-level workspace with children shows its name as the only crumb.
  await expect(topHeader.locator("[data-crumb]")).toHaveCount(0);
});

test("▾ lists the siblings with the workspace you came from first, marked back @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { ids, names } = await makeWorkspaces(page, 4);
  const [top, a, b, c] = ids;
  await place(page, { [a]: top, [b]: top, [c]: top });
  await open(page, a);
  await open(page, c);
  await open(page, b);

  await headerOf(page, b).getByTestId("workspace-breadcrumb-siblings").click();
  const items = page.getByTestId("workspace-breadcrumb-menu").locator("[data-sibling]");
  // Never the current one; the workspace left last comes first, marked back.
  await expect(items).toHaveCount(2);
  await expect(items.first()).toHaveAttribute("data-sibling", c);
  await expect(items.first()).toHaveAttribute("data-back", "");
  await expect(items.first()).toContainText("back");
  await expect(items.first()).toContainText(names[3]);
  await expect(items.last()).toHaveAttribute("data-sibling", a);
  await expect(items.last()).not.toContainText("back");
  // Each shows its status.
  await expect(items.first()).toContainText(/idle|working|needs you|closed/);

  // Back is one click.
  await items.first().click();
  await expect.poll(() => activeId(page)).toBe(c);
});

test("a top-level workspace with children lists them under ▾, and one without shows no breadcrumb @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { ids } = await makeWorkspaces(page, 3);
  const [top, kid, alone] = ids;
  await place(page, { [kid]: top });
  await open(page, kid);
  await open(page, top);
  await headerOf(page, top).getByTestId("workspace-breadcrumb-siblings").click();
  const items = page.getByTestId("workspace-breadcrumb-menu").locator("[data-sibling]");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveAttribute("data-sibling", kid);
  await expect(items.first()).toHaveAttribute("data-back", "");
  await page.keyboard.press("Escape");

  // Unnested, it looks as it did: no breadcrumb.
  await open(page, alone);
  await expect(
    page.locator(`[data-tile-frame="${alone}"]`).getByTestId("workspace-breadcrumb"),
  ).toHaveCount(0);
});

test("a narrow header folds the middle crumbs into … and shows them as a menu @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { ids, names } = await makeWorkspaces(page, 3);
  const [top, mid, leaf] = ids;
  await place(page, { [mid]: top, [leaf]: mid });
  await open(page, leaf);
  const header = headerOf(page, leaf);
  await expect(header.getByTestId("workspace-breadcrumb-fold")).toHaveCount(0);

  // A header too narrow for the whole trail.
  await header.evaluate((el) => {
    el.style.width = "260px";
  });
  const fold = header.getByTestId("workspace-breadcrumb-fold");
  await expect(fold).toBeVisible();
  await expect(fold).toHaveText("…");
  // The current name is still there, and the middle one is in the menu.
  await expect(header.locator("[aria-current='page']")).toHaveText(names[2]);
  await fold.click();
  const hidden = page.locator(`[role='menuitem'][data-crumb='${mid}']`);
  await expect(hidden).toBeVisible();
  await hidden.click();
  await expect.poll(() => activeId(page)).toBe(mid);
});
