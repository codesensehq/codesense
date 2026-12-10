// SPDX-License-Identifier: MIT
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * With tiles on, a workspace is a rectangle of tiles and each tile a tab group: what a tile's tab
 * bar does changes that tile alone. Three tiles: A a workspace, B an agent moved into a tile of
 * its own, and C an agents' workspace drawn as the active one. Picking, opening, closing or
 * dragging a tab in A keeps B and C where they are, the same bodies (never remounted), C still
 * showing the same agent.
 */

// The mock's second team, whose story workspace runs three agents.
const ORG = "abacus/labs";
const TEAM = "riverside";
const TEAM_KEY = `${ORG}:${TEAM}`;
// One of its agents, which finds the workspace; it is the active one there.
const LEAD = "sess-sv-lead";
// Another of its agents, moved into a tile of its own.
const MOVED = "sess-sv-review";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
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
  page.locator(`[data-tile-frame="${id}"] > [data-testid="tile-tab-bar"]`);
const tabIn = (bar: Locator, key: string) => bar.locator(`[data-tile-tab="${key}"] [role="tab"]`);

/** The team's tiles: A its content workspace, B an agent moved into a tile beside it, and C the
 *  story workspace drawn as the active one; B's and C's bodies marked. Returns A's bar and the
 *  three keys. */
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
  const { story: c, leaves } = await tilesOf(page);
  const a = leaves.find((id) => id !== c)!;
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
    [TEAM_KEY, c] as const,
  );
  const tiles = { a, b: MOVED, c };
  await expect
    .poll(async () => (await tilesOf(page)).leaves.sort(), { timeout: 20_000 })
    .toEqual([a, MOVED, c].sort());
  const order = (await tilesOf(page)).leaves;
  const bar = barOf(page, a);
  await expect(bar.getByRole("tab")).toHaveCount(2);
  await expect(tabIn(barOf(page, c), LEAD)).toHaveAttribute("aria-selected", "true");
  for (const key of [MOVED, c]) await markBody(page, key);
  return { tiles, order, bar };
}

const body = (page: Page, key: string) => page.locator(`[data-tile-body="${key}"]`);

/** Marks tile `key`'s body element, to tell later whether it is the same one. */
const markBody = (page: Page, key: string) =>
  body(page, key).evaluate((el, key) => {
    ((window as unknown as { bodies?: Record<string, Element> }).bodies ??= {})[key] = el;
  }, key);
const sameBody = (page: Page, key: string) =>
  body(page, key).evaluate(
    (el, key) => (window as unknown as { bodies: Record<string, Element> }).bodies[key] === el,
    key,
  );

/** B and C still drawn where they were, the same bodies, C still showing its lead agent. */
async function expectOthersKept(
  page: Page,
  { tiles, order }: { tiles: { b: string; c: string }; order: string[] },
) {
  await expect.poll(async () => (await tilesOf(page)).leaves, { timeout: 15_000 }).toEqual(order);
  for (const key of [tiles.b, tiles.c]) {
    await expect(body(page, key)).toBeVisible();
    expect(await sameBody(page, key)).toBe(true);
  }
  await expect(tabIn(barOf(page, tiles.c), LEAD)).toHaveAttribute("aria-selected", "true");
}

/** The tabs a bar holds: those it draws, and those folded into its "+N". */
const tabsInBar = (bar: Locator) =>
  bar.evaluate((el) => {
    const folded = [...el.querySelectorAll("button")]
      .map((b) => /^(\d+) more tabs$/.exec(b.getAttribute("aria-label") ?? "")?.[1])
      .find(Boolean);
    return el.querySelectorAll('[role="tab"]').length + Number(folded ?? 0);
  });

const leftKeys = (bar: Locator) =>
  bar
    .locator("[data-tile-tab]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-tile-tab")!));

test("picking a tab in one tile keeps the other tiles and their bodies @p0", async ({ page }) => {
  const shown = await open(page);
  const [, second] = await leftKeys(shown.bar);
  await tabIn(shown.bar, second).click();
  await expect(tabIn(shown.bar, second)).toHaveAttribute("aria-selected", "true");
  await expectOthersKept(page, shown);
});

test("+ New tab in one tile keeps the other tiles and their bodies @p0", async ({ page }) => {
  const shown = await open(page);
  await shown.bar.getByRole("button", { name: "New tab" }).click();
  await page.locator('[data-new-tab-row="Terminal"]').click();
  // Three tabs, those the bar's width can't draw folded into its "+N".
  await expect.poll(() => tabsInBar(shown.bar)).toBe(3);
  await expectOthersKept(page, shown);
});

test("closing a tab in one tile keeps the other tiles and their bodies @p0", async ({ page }) => {
  const shown = await open(page);
  const [first] = await leftKeys(shown.bar);
  const name = await tabIn(shown.bar, first).getAttribute("aria-label");
  await shown.bar.getByRole("button", { name: `Close ${name}` }).click();
  await expect(shown.bar.getByRole("tab")).toHaveCount(1);
  await expectOthersKept(page, shown);
});

test("dragging a tab along its tile's bar keeps the other tiles and their bodies @p0", async ({
  page,
}) => {
  const shown = await open(page);
  const [first, second] = await leftKeys(shown.bar);
  const from = (await tabIn(shown.bar, second).boundingBox())!;
  const to = (await tabIn(shown.bar, first).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  // The tab moved along its own bar, before the first, and split nothing off.
  await expect.poll(() => leftKeys(shown.bar)).toEqual([second, first]);
  await expectOthersKept(page, shown);
});
