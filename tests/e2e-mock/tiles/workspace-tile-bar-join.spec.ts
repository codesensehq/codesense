// SPDX-License-Identifier: MIT
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * With tiles on, a tile dragged onto a workspace tile's tab bar joins it there as a tab. Three
 * tiles: A a workspace, B the story workspace drawn as the active one, and C an agent moved into
 * a tile of its own. While C hovers A's bar the bar marks the gap it would drop in, and Esc
 * cancels with nothing moved; dropped, C is a tab of A, shown, its tile gone and its body the same
 * element under the same key (moved, never remounted).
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

/** Presses C's tab and moves it over A's bar, past its first tab. */
async function dragOverBar(page: Page, aBar: Locator, c: string) {
  const from = (await tabIn(barOf(page, c), c).boundingBox())!;
  const tabs = aBar.locator("[data-tile-tab]");
  const last = (await tabs.last().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width - 2, last.y + last.height / 2, { steps: 12 });
}

test("a tile dropped on a workspace tile's tab bar joins it as a tab, its body kept @p1", async ({
  page,
}) => {
  const { a, b, c } = await open(page);
  const aBar = barOf(page, a);
  const before = await aBar.locator("[data-tile-tab]").count();

  // Hovering, A's bar marks the gap; Esc cancels and nothing moves.
  await dragOverBar(page, aBar, c);
  await expect(aBar.locator("[data-tile-tab].border-accent")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(aBar.locator("[data-tile-tab].border-accent")).toHaveCount(0);
  expect((await tilesOf(page)).leaves.sort()).toEqual([a, b, c].sort());

  // Dropped, C is A's shown tab after its terminals, and its tile is gone.
  await dragOverBar(page, aBar, c);
  await page.mouse.up();
  await expect.poll(async () => (await tilesOf(page)).leaves.sort()).toEqual([a, b].sort());
  const shown = barOf(page, a);
  await expect(shown.locator("[data-tile-tab]")).toHaveCount(before + 1);
  await expect(tabIn(shown, c)).toHaveAttribute("aria-selected", "true");

  // The same body under the same key: moved, never remounted.
  await expect(body(page, c)).toBeVisible();
  expect(
    await body(page, c).evaluate((el) => (window as unknown as { cBody: Element }).cBody === el),
  ).toBe(true);
});
