// SPDX-License-Identifier: MIT
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * A tab dragged out of one workspace tile joins another tile group's tab bar, whatever the tab is
 * (a terminal, an agent, a chat, a file), the bar marking the gap; dragged to a tile's edge it
 * makes a new tile group, the edge outlined as a new group; dropped where nothing takes it, it
 * says why.
 */

// The mock's second team, whose story workspace runs three agents.
const ORG = "abacus/labs";
const TEAM = "riverside";
const TEAM_KEY = `${ORG}:${TEAM}`;
const LEAD = "sess-sv-lead";
const CELLS = "/src/shared/stores/tile-cell-tabs.ts";
const TABS = "/src/shared/tiling/tile-tabs.ts";
const TREE = "/src/shared/tiling/mosaic-tree.ts";
const STORE = "/src/shared/stores/viewer-store.ts";

test.describe.configure({ timeout: 120_000 });

const barOf = (page: Page, id: string) =>
  page
    .locator(
      `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${id}"] > [data-testid="tile-tab-bar"]`,
    )
    .first();
const tabIn = (bar: Locator, key: string) => bar.locator(`[data-tile-tab="${key}"] [role="tab"]`);

/** The story workspace's id (while its terminal is in its strip), and the tree's leaves. */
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
      );
      const story =
        (s.workspaces[teamKey] as { id: string }[]).find((w) => key?.endsWith(`|${w.id}`))?.id ??
        "";
      const root = selectForegroundTileRoot(s, teamKey);
      return { story, leaves: leafWorkspaceIds(root) as string[] };
    },
    [TREE, STORE, TEAM_KEY, LEAD] as const,
  );

/** Two workspace tiles: A, and B the story workspace with its agents' terminals. */
async function open(page: Page) {
  await page.setViewportSize({ width: 2800, height: 1000 });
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
  // The story workspace is drawn as a tile beside A once it is the active one.
  await page.evaluate(
    ([teamKey, id]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, id),
    [TEAM_KEY, b] as const,
  );
  await expect.poll(async () => (await tilesOf(page)).leaves.length, { timeout: 20_000 }).toBe(2);
  await expect(barOf(page, a)).toBeVisible();
  await expect(barOf(page, b)).toBeVisible();
  return { a, b };
}

/** Adds `key` as a tab of `cell` and shows it. */
const addTab = (page: Page, cell: string, key: string) =>
  page.evaluate(
    async ([cells, tabs, teamKey, cell, key]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const { activateTab, openTab } = await import(/* @vite-ignore */ tabs);
      const store = useTileCellTabs.getState();
      store.update(teamKey, (m: unknown) => openTab(m, cell, key, { activate: false }));
      store.update(teamKey, (m: unknown) => activateTab(m, cell, key));
    },
    [CELLS, TABS, TEAM_KEY, cell, key] as const,
  );

const keysOfBar = (bar: Locator) =>
  bar
    .locator("[data-tile-tab]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-tile-tab")));

/** The kinds the mock can draw in a bar: an agent's terminal and a file. The chat and agent
 *  tabs, which the mock has no body for, are the handler's unit tests. */
const KINDS: { kind: string; key: string | null }[] = [
  { kind: "terminal", key: null },
  { kind: "file", key: `doc:${ORG}:${TEAM}/moving-notes.md` },
];

/** The key of the tab to drag: the kind's, added to B, or B's first terminal tab. */
async function sourceKey(page: Page, b: string, k: (typeof KINDS)[number]) {
  if (k.key) {
    await addTab(page, b, k.key);
    return k.key;
  }
  const keys = await keysOfBar(barOf(page, b));
  return keys.find((key) => key === LEAD) ?? keys.find((key) => key !== b)!;
}

async function press(page: Page, b: string, key: string) {
  await expect(barOf(page, b).locator(`[data-tile-tab="${key}"]`)).toBeVisible();
  const from = (await tabIn(barOf(page, b), key).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
}

for (const k of KINDS) {
  test(`a ${k.kind} tab dropped on another group's tab bar joins it @p1`, async ({ page }) => {
    const { a, b } = await open(page);
    const key = await sourceKey(page, b, k);
    const aBar = barOf(page, a);
    const before = await keysOfBar(aBar);
    await press(page, b, key);
    const last = (await aBar.locator("[data-tile-tab]").last().boundingBox())!;
    await page.mouse.move(last.x + last.width - 2, last.y + last.height / 2, { steps: 12 });
    await expect(aBar.locator("[data-tile-tab].border-accent")).toHaveCount(1);
    await page.mouse.up();
    await expect.poll(() => keysOfBar(barOf(page, a))).toContain(key);
    expect((await keysOfBar(barOf(page, a))).length).toBe(before.length + 1);
    expect(await keysOfBar(barOf(page, b))).not.toContain(key);
  });

  test(`a ${k.kind} tab dragged to a tile's edge shows a new group and makes one @p1`, async ({
    page,
  }) => {
    const { a, b } = await open(page);
    const key = await sourceKey(page, b, k);
    await press(page, b, key);
    const body = (await page.locator(`[data-tile-body="${a}"]`).boundingBox())!;
    await page.mouse.move(body.x + body.width - 6, body.y + body.height / 2, { steps: 12 });
    await expect(page.locator("[data-tile-drag-layer] [data-new-group]")).toBeVisible();
    await page.mouse.up();
    await expect.poll(async () => (await tilesOf(page)).leaves.length).toBe(3);
    expect((await tilesOf(page)).leaves.some((id) => id === key || id.includes(key))).toBe(true);
  });
}

test("a tab dropped where nothing takes it says why @p1", async ({ page }) => {
  const { a, b } = await open(page);
  const key = await sourceKey(page, b, KINDS[1]!);
  await press(page, b, key);
  // A workspace tile's centre takes no tab: its bar does.
  const body = (await page.locator(`[data-tile-body="${a}"]`).boundingBox())!;
  await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByTestId("status-line")).toContainText("Nothing to drop on here");
  expect((await tilesOf(page)).leaves.length).toBe(2);
});
