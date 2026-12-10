// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * The left nav's Workspaces list with tiles and the main workspace slot on: the open workspaces
 * come first in their ⌘1…9 order, which using one doesn't change; a workspace expands to its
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

test("the list keeps the open workspaces in their ⌘1…9 order when one is used @p1", async ({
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
  // Using a workspace lands on it and moves no row, with the pointer over the list or gone.
  await expect(
    list.locator(`[data-workspace-row='${last}'] [data-tree-nav]`).first(),
  ).toHaveAttribute("aria-current", "page");
  expect(await rowIds(page)).toEqual(before);
  await page.mouse.move(900, 400);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await rowIds(page)).toEqual(before);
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

test("no row has a dot or a 'No workspace' row, and each wears the workspace icon @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);
  await expect.poll(async () => (await rowIds(page)).length).toBeGreaterThan(0);
  await expect(list.locator("[data-dot]")).toHaveCount(0);
  await expect(list.getByText(/^No workspace/)).toHaveCount(0);
  await expect(list.getByText("No saved workspaces yet")).toHaveCount(0);
  const rows = (await rowIds(page)).length;
  await expect(list.locator("[data-workspace-icon]")).toHaveCount(rows);
  // An open row's icon is the foreground colour; none is a Layers-less bullet.
  await expect(list.locator("[data-workspace-icon='open']").first()).toHaveClass(/text-foreground/);
});

test("rows of one name are told apart by folder, and a story workspace reads its own layout @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);
  await page.evaluate(async (teamKey) => {
    const viewer = (await import("/src/shared/stores/viewer-store.ts")).useViewerStore;
    const ws = (id: string, cwd: string, extra: object = {}) => ({
      id,
      kind: "generic",
      cwd,
      status: "ready",
      ...extra,
    });
    viewer.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [teamKey]: [
          ...(s.workspaces[teamKey] ?? []),
          ws("generic:/site-ctx/content", "/site-ctx/content"),
          ws("generic:/docs-main/content", "/docs-main/content"),
          ws("story:story-1", "/wt/story-1", {
            kind: "story",
            storyId: "story-1",
            storyFilePath: "/stories/story-1.md",
          }),
        ],
      },
    }));
  }, RIVERSIDE);
  const suffixes = list.locator("[data-name-suffix]");
  await expect(suffixes.filter({ hasText: "site-ctx" })).toHaveCount(1);
  await expect(suffixes.filter({ hasText: "docs-main" })).toHaveCount(1);

  // The story workspace shows placeholders while its file is read, then its own groups.
  const story = list.locator("[data-workspace-row='story:story-1']");
  await story.getByRole("button", { name: /^Show .*'s tiles$/ }).click();
  const seed = (state: "loading" | "ready") =>
    page.evaluate(
      async ([teamKey, state]) => {
        const keys = await import("/src/shared/lib/workspace-key.ts");
        const m = await import("/src/features/workspaces-nav/lib/stored-layouts.ts");
        const key = keys.workspaceKey(teamKey, {
          id: "story:story-1",
          kind: "story",
          storyId: "story-1",
        });
        const leaf = (id: string) => ({ kind: "leaf", id });
        m.useStoredLayouts.setState({
          byKey: {
            [key]:
              state === "loading"
                ? { status: "loading" }
                : {
                    status: "ready",
                    tree: {
                      kind: "split",
                      axis: "row",
                      sizes: [1, 1, 1],
                      children: [leaf("story:story-1"), leaf("doc:a.md"), leaf("doc:b.md")],
                    },
                    tabs: new Map(),
                    minimized: [],
                  },
          },
        });
      },
      [RIVERSIDE, state] as const,
    );
  await seed("loading");
  await expect(list.locator("[data-layout-skeleton]")).toBeVisible();
  await expect(list.getByText("No tiles")).toHaveCount(0);
  await seed("ready");
  await expect(list.locator("[data-layout-skeleton]")).toHaveCount(0);
  await expect(list.getByText("No tiles")).toHaveCount(0);
  await expect(story.locator("xpath=..").locator("[data-tile-group]")).toHaveCount(2);
});
