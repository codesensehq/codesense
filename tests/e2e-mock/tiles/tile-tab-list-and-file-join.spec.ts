// SPDX-License-Identifier: MIT
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * A workspace tile's tab bar measures its tabs, as the column bar and the workspace pills do: a
 * tab that does not fit folds into the bar's +N list, listed and pickable, and none is clipped
 * without it; the shown tab stays; widening the tile brings the tabs back. And a file tab of one
 * workspace tile dropped on another's populated bar moves into that tab group, shown there.
 */

// The mock's second team, whose story workspace runs three agents.
const ORG = "abacus/labs";
const TEAM = "riverside";
const TEAM_KEY = `${ORG}:${TEAM}`;
// One of its agents, which finds the story workspace.
const LEAD = "sess-sv-lead";
// Another of its agents, moved into a tile of its own: C.
const MOVED = "sess-sv-review";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const CELLS = "/src/shared/stores/tile-cell-tabs.ts";
const TABS = "/src/shared/tiling/tile-tabs.ts";
const TREE = "/src/shared/tiling/mosaic-tree.ts";
const STORE = "/src/shared/stores/viewer-store.ts";

/** The story workspace's id, and the leaves of the tree the tile host draws. */
const tilesOf = (page: Page) =>
  page.evaluate(
    async ([tree, store, teamKey, lead]) => {
      const { leafWorkspaceIds } = await import(/* @vite-ignore */ tree);
      const { selectForegroundTileRoot } = await import(/* @vite-ignore */ store);
      const s = window.__stores!.useViewerStore.getState();
      const key = Object.keys(s.terminalLayout.byKey).find(
        (key) =>
          key.startsWith(`${teamKey}|`) &&
          (s.terminalLayout.byKey[key] as { tabs: { id: string }[] }).tabs.some(
            (t) => t.id === lead,
          ),
      )!;
      const story = (s.workspaces[teamKey] as { id: string }[]).find((w) =>
        key.endsWith(`|${w.id}`),
      )!.id;
      return { story, leaves: leafWorkspaceIds(selectForegroundTileRoot(s, teamKey)) as string[] };
    },
    [TREE, STORE, TEAM_KEY, LEAD] as const,
  );

// The setup moves a terminal and draws three tiles, slow on a loaded runner.
test.describe.configure({ timeout: 120_000 });

const barOf = (page: Page, id: string) =>
  page.locator(`[data-tile-frame="${id}"] > [data-testid="tile-tab-bar"]`).first();
const tabIn = (bar: Locator, key: string) => bar.locator(`[data-tile-tab="${key}"] [role="tab"]`);
const body = (page: Page, key: string) => page.locator(`[data-tile-body="${key}"]`);

/** The team's three tiles, C's body marked to tell later whether it is the same element. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1800, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stores?.useViewerStore.getState();
          return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
        }),
      { timeout: 45_000 },
    )
    .toBe(true);
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [ORG, TEAM] as const,
  );
  const { story: b, leaves } = await tilesOf(page);
  const a = leaves.find((id) => id !== b)!;
  const opened = await page.evaluate(
    async ([tiles, teamKey, tabId, beside]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      return openTerminalInTile(
        teamKey,
        { kind: "shell", tabId },
        { beside, axis: "row", side: "after" },
        null,
      ).status as string;
    },
    [TILES, TEAM_KEY, MOVED, a] as const,
  );
  expect(opened).toBe("opened");
  await page.evaluate(
    ([teamKey, id]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, id),
    [TEAM_KEY, b] as const,
  );
  await expect
    .poll(async () => (await tilesOf(page)).leaves.sort(), { timeout: 20_000 })
    .toEqual([a, MOVED, b].sort());
  await expect(body(page, MOVED)).toBeVisible();
  await body(page, MOVED).evaluate((el) => {
    (window as unknown as { cBody?: Element }).cBody = el;
  });
  return { a, b, c: MOVED };
}

/** Adds file tabs (not shown) to `cell`, the keys' names as long as `name` says. */
const addFiles = (page: Page, cell: string, files: string[]) =>
  page.evaluate(
    async ([cells, tabs, teamKey, cell, keys]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const { openTab } = await import(/* @vite-ignore */ tabs);
      useTileCellTabs
        .getState()
        .update(teamKey, (map: unknown) =>
          keys.reduce((m: unknown, key: string) => openTab(m, cell, key, { activate: false }), map),
        );
    },
    [CELLS, TABS, TEAM_KEY, cell, files.map((f) => `doc:${TEAM_KEY}/${f}`)] as const,
  );

const cellKeys = (page: Page, cell: string) =>
  page.evaluate(
    async ([cells, tabs, teamKey, cell]) => {
      const { cellsOfTeam, useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const { tabsOf } = await import(/* @vite-ignore */ tabs);
      return tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell) as {
        keys: string[];
        active: string;
      };
    },
    [CELLS, TABS, TEAM_KEY, cell] as const,
  );

/** The tabs a bar draws and the ones its +N lists: a workspace's bar also draws its terminals'. */
const barCounts = async (bar: Locator) => {
  const more = bar.locator("[data-tile-tab-more]");
  const folded = (await more.count()) ? Number((await more.textContent())!.replace(/\D/g, "")) : 0;
  return { drawn: await bar.locator("[data-tile-tab]").count(), folded };
};

const LONG = [
  "a-coordinator-notes-with-a-very-long-name-one.md",
  "a-coordinator-notes-with-a-very-long-name-two.md",
  "a-coordinator-notes-with-a-very-long-name-three.md",
];

test("a narrow workspace tile folds the tabs that do not fit into +N, none clipped, the shown one kept @p1", async ({
  page,
}) => {
  const { a } = await open(page);
  const bar = barOf(page, a);
  const was = await barCounts(bar);
  await addFiles(page, a, LONG);
  const more = bar.locator("[data-tile-tab-more]");

  // Not all fit: some are in +N, and every tab is in the bar or in the list.
  await expect(more).toBeVisible();
  const { drawn, folded } = await barCounts(bar);
  expect(drawn + folded).toBe(was.drawn + was.folded + LONG.length);
  expect(folded).toBeGreaterThan(0);
  // None is clipped under the bar's edge: each drawn tab ends inside the tab list.
  const list = (await bar.getByRole("tablist").boundingBox())!;
  for (const tab of await bar.locator("[data-tile-tab]").all()) {
    const box = (await tab.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(list.x + list.width + 1);
  }
  // The shown tab stays in the bar.
  await expect(bar.locator("[role=tab][aria-selected=true]")).toHaveCount(1);

  // A folded tab is listed, and picking it shows it.
  await more.click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveCount(folded);
  await items.first().click();
  await expect(bar.locator("[role=tab][aria-selected=true]")).toHaveCount(1);
  await expect(bar.locator("[role=tab][aria-selected=true]")).not.toHaveText(/Terminal|Review/);
});

test("widening the tile brings folded tabs back into the bar @p1", async ({ page }) => {
  const { a } = await open(page);
  await addFiles(page, a, LONG);
  const bar = barOf(page, a);
  await expect(bar.locator("[data-tile-tab-more]")).toBeVisible();
  const narrow = await bar.locator("[data-tile-tab]").count();
  await page.setViewportSize({ width: 3200, height: 950 });
  await expect(async () => {
    expect(await bar.locator("[data-tile-tab]").count()).toBeGreaterThan(narrow);
  }).toPass();
});

test("a file tab of one workspace tile dropped on another's populated tab bar moves into it, shown @p1", async ({
  page,
}) => {
  const { a, b } = await open(page);
  const file = "moving-notes.md";
  const key = `doc:${TEAM_KEY}/${file}`;
  await addFiles(page, b, [file]);
  await page.evaluate(
    async ([cells, tabs, teamKey, cell, key]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const { activateTab } = await import(/* @vite-ignore */ tabs);
      useTileCellTabs.getState().update(teamKey, (m: unknown) => activateTab(m, cell, key));
    },
    [CELLS, TABS, TEAM_KEY, b, key] as const,
  );
  const aBar = barOf(page, a);
  const from = (await tabIn(barOf(page, b), key).boundingBox())!;
  const tabs = aBar.locator("[data-tile-tab]");
  const last = (await tabs.last().boundingBox())!;
  const before = await barCounts(aBar);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width - 2, last.y + last.height / 2, { steps: 12 });
  await expect(aBar.locator("[data-tile-tab].border-accent")).toHaveCount(1);
  await page.mouse.up();

  // Left B's tab group, and is A's shown tab.
  await expect.poll(async () => (await cellKeys(page, b)).keys).not.toContain(key);
  const held = await cellKeys(page, a);
  expect(held.keys).toContain(key);
  expect(held.active).toBe(key);
  await expect(tabIn(barOf(page, a), key)).toHaveAttribute("aria-selected", "true");
  const after = await barCounts(barOf(page, a));
  expect(after.drawn + after.folded).toBe(before.drawn + before.folded + 1);
});
