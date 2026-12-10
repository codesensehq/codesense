// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "../../support/quarantine-playwright";

import { mainSlotOn } from "./fixtures/app-layout";

/**
 * The Foreman workspace, with tiles on (`?tiles=on`): a start lands on it, focused in the
 * foreground (the bottom pane, or main when main is the slot) and running the Foreman; landing
 * leaves a hidden bottom pane hidden (no workspace open shows it), so with the bottom pane as the
 * foreground the person shows it, as they would, before looking for the Foreman there; no menu
 * offers to close, end, delete or duplicate it; the identity menu's Foreman item shows it, from
 * another team too, and brings its Foreman back once its tab has closed; and a Foreman that can't
 * start (`?foreman=fails`) says why on the workspace's setup line, with Retry and the setup guide.
 */

/** The Foreman workspace's id, from the file the app and the backend read it from. */
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;

const viewer = (page: Page) =>
  page.evaluate((id) => {
    const stores = window.__stores;
    if (!stores) return { teamKey: "", active: null, open: [], terminalVisible: false, teams: [] };
    const s = stores.useViewerStore.getState();
    const { activeOrgSlug, activeTeamName } = stores.useOrgStore.getState();
    const teamKey = `${activeOrgSlug}:${activeTeamName}`;
    return {
      teamKey,
      active: s.activeWorkspace[teamKey] ?? null,
      open: (s.workspaces[teamKey] ?? []).map((w: { id: string }) => w.id),
      terminalVisible: s.terminalVisible,
      // Every team that has it open: only ever one.
      teams: Object.entries(s.workspaces)
        .filter(([, list]) => list.some((w: { id: string }) => w.id === id))
        .map(([team]) => team),
    };
  }, FOREMAN);

/** The Foreman's tab in its workspace's tile. */
const foremanTab = (page: Page) =>
  page.locator(`[data-tile-body="${FOREMAN}"]`).getByRole("tab", { name: /Foreman/ });

/** Shows the bottom pane as the person would, by its Expand button, when it is hidden. */
async function showBottomPane(page: Page) {
  if ((await viewer(page)).terminalVisible) return;
  await page.getByRole("button", { name: /^Expand terminal/ }).click();
  await expect.poll(async () => (await viewer(page)).terminalVisible).toBe(true);
}

/** Starts the app and waits for it to land on the Foreman workspace; unless `landingOnly`, then
 *  shows the foreground it landed in (a first run's bottom pane starts hidden). */
async function start(page: Page, search = "", { landingOnly = false } = {}) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?tiles=on${search}`);
  await expect.poll(async () => (await viewer(page)).active, { timeout: 60_000 }).toBe(FOREMAN);
  if (!landingOnly) await showBottomPane(page);
}

test("a start lands on the Foreman workspace, focused and shown in the foreground @p0", async ({
  page,
}) => {
  await start(page, "", { landingOnly: true });
  const v = await viewer(page);
  expect(v.open).toContain(FOREMAN);
  const tile = page.locator(`[data-tile-body="${FOREMAN}"][data-tile-shown="true"]`);
  if (await mainSlotOn(page)) {
    // Main is the slot: its tile is drawn in main, nothing to show first.
    await expect(page.locator('[data-tile-area="main"]').locator(tile)).toBeVisible();
  } else {
    // The bottom pane is the foreground: the landing leaves the first run's hidden pane hidden
    // (no workspace open shows it), and once the person shows it the Foreman's tile is there.
    expect(v.terminalVisible).toBe(false);
    await expect(tile).toBeHidden();
    await showBottomPane(page);
  }
  await expect(tile).toBeVisible();
  // Its row in the Workspaces list is the current one.
  await expect(
    page
      .getByTestId("workspaces-list")
      .locator("visible=true")
      .locator(`[data-workspace-row="${FOREMAN}"] [data-tree-nav]`),
  ).toHaveAttribute("aria-current", "page");
  // Its tab runs the Foreman.
  await expect(foremanTab(page)).toBeVisible();
});

test("no menu, key or button closes, ends, deletes or duplicates it @p0", async ({ page }) => {
  await start(page);
  const gone = /^(Close|Delete|Duplicate|End|Hide)\b/;
  // Its row in the Workspaces list: the close and end keys leave it.
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByRole("tree", { name: "Workspaces" });
  const rowButton = list.locator(`[data-workspace-row="${FOREMAN}"] [data-tree-nav]`);
  await rowButton.focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+Shift+W");
  await page.keyboard.press("ControlOrMeta+Shift+Backspace");
  await expect(rowButton).toBeVisible();
  expect((await viewer(page)).open).toContain(FOREMAN);
  // Its row's menu: it renames, and offers nothing that ends or copies it.
  await list.getByRole("treeitem", { name: /^Foreman, open/ }).hover();
  await list.getByRole("button", { name: "More for Foreman" }).click();
  const row = page
    .getByRole("menu")
    .filter({ has: page.getByRole("menuitem", { name: /^Rename/ }) });
  await expect(row).toBeVisible();
  await expect(row.getByRole("menuitem", { name: gone })).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect((await viewer(page)).open).toContain(FOREMAN);
});

test("the identity menu's Foreman item shows it from another workspace @p0", async ({ page }) => {
  await start(page);
  const teamKey = (await viewer(page)).teamKey;
  await page.evaluate(async (team) => {
    const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
    await app.newNamedWorkspace(team, { name: "Elsewhere" });
  }, teamKey);
  await expect.poll(async () => (await viewer(page)).active).not.toBe(FOREMAN);
  await page.getByTestId("identity-menu-trigger").click();
  await page.getByTestId("identity-menu-foreman").click();
  await expect.poll(async () => (await viewer(page)).active).toBe(FOREMAN);
});

test("a Foreman that can't start says why on its setup line, with Retry and the setup guide @p0", async ({
  page,
}) => {
  await start(page, "&foreman=fails");
  await expect(page.getByText("Claude isn't installed").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Setup guide" })).toBeVisible();
});

test("its Foreman comes back when its tab has closed and the Foreman is opened again @p0", async ({
  page,
}) => {
  await start(page);
  const body = page.locator(`[data-tile-body="${FOREMAN}"]`);
  await foremanTab(page).click();
  await body.getByRole("button", { name: /^Close Foreman/ }).click();
  await expect(foremanTab(page)).toHaveCount(0);
  // The workspace stays open, on its empty state.
  expect((await viewer(page)).open).toContain(FOREMAN);
  await page.getByTestId("identity-menu-trigger").click();
  await page.getByTestId("identity-menu-foreman").click();
  await expect(foremanTab(page)).toBeVisible();
});

test("shown from another team, it is the one Foreman workspace, in its own team @p0", async ({
  page,
}) => {
  await start(page);
  const home = (await viewer(page)).teamKey;
  const other = await page.evaluate((team) => {
    const org = window.__stores!.useOrgStore.getState();
    for (const o of org.orgs)
      for (const t of o.teams)
        if (`${o.slug}:${t.name}` !== team) {
          org.setActiveTeamIn(o.slug, t.name);
          return `${o.slug}:${t.name}`;
        }
    return null;
  }, home);
  expect(other).not.toBeNull();
  await expect.poll(async () => (await viewer(page)).teamKey).toBe(other);
  await page.getByTestId("identity-menu-trigger").click();
  await page.getByTestId("identity-menu-foreman").click();
  await expect.poll(async () => (await viewer(page)).teamKey).toBe(home);
  expect((await viewer(page)).active).toBe(FOREMAN);
  expect((await viewer(page)).teams).toEqual([home]);
});
