// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * With tiles on, ⌥⌘← and ⌥⌘→ on a clicked tile tab move focus to the tile beside; at the edge
 * focus stays in the tile. Three tiles in a row: A a workspace, B an agent moved into a tile of
 * its own, and C the story workspace.
 */

const ORG = "abacus/labs";
const TEAM = "riverside";
const TEAM_KEY = `${ORG}:${TEAM}`;
const LEAD = "sess-sv-lead";
const MOVED = "sess-sv-review";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const TREE = "/src/shared/tiling/mosaic-tree.ts";
const STORE = "/src/shared/stores/viewer-store.ts";

test.describe.configure({ timeout: 120_000 });

const leavesOf = (page: Page) =>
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

/** Draws A | B | C and returns their ids in left-to-right order. */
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
  const { story: c, leaves } = await leavesOf(page);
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
  await expect
    .poll(async () => (await leavesOf(page)).leaves.sort(), { timeout: 20_000 })
    .toEqual([a, MOVED, c].sort());
  return (await leavesOf(page)).leaves;
}

const selectedTab = (page: Page, id: string) =>
  page.locator(`[data-tile-frame="${id}"] [role="tab"][aria-selected="true"]`).first();

/** The tile whose frame holds keyboard focus, or "outside" when none does. */
const focusedFrame = (page: Page) =>
  page.evaluate(
    () =>
      document.activeElement?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame ??
      "outside",
  );

test("⌥⌘← from a clicked tab focuses the tile to the left, not outside the tiles @p0", async ({
  page,
}) => {
  const order = await open(page);
  await selectedTab(page, order[1]).click();
  await expect.poll(() => focusedFrame(page)).toBe(order[1]);
  await page.keyboard.press("Meta+Alt+ArrowLeft");
  await expect.poll(() => focusedFrame(page)).toBe(order[0]);
  await page.keyboard.press("Meta+Alt+ArrowRight");
  await expect.poll(() => focusedFrame(page)).toBe(order[1]);
});

test("⌥⌘← and ⌥⌘→ at the edge keep focus in the tile @p0", async ({ page }) => {
  const order = await open(page);
  await selectedTab(page, order[0]).click();
  await page.keyboard.press("Meta+Alt+ArrowLeft");
  await expect.poll(() => focusedFrame(page)).toBe(order[0]);
  await selectedTab(page, order[2]).click();
  await page.keyboard.press("Meta+Alt+ArrowRight");
  await expect.poll(() => focusedFrame(page)).toBe(order[2]);
});
