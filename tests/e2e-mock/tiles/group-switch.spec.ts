// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { devices, expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { hostLoads, probeCounts, watchProbeLoads, writeProbe } from "./fixtures/probe";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Two named groups that share a tile, in the app with tiles on (`?tiles=on`): ⌃⌘2 shows the
 * second group in one write, the shared tile keeps its node and its place, the second group's
 * own tile paints, and ⌃⌘1 brings focus back to the tile it was on in the first group.
 */

// The mock's first team, the one the app opens on and whose panes `/__mock-panes/` serves.
const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;
// The group keys are macOS only: both engines run as a Mac's.
test.use({ userAgent: devices["Desktop Safari"].userAgent });

const frameSelector = (id: string) => `iframe[src*="/${id}.html"]`;
const bodyOf = (page: Page, id: string) => page.locator(`[data-tile-body="${dashboardKey(id)}"]`);

/** Makes a named group through the store's write of the window's named groups, and gives it
 *  `root` as its tiles. */
const makeGroup = (page: Page, name: string, root: SavedNode) =>
  page.evaluate(
    async ([teamKey, name, root]) => {
      const viewer = await import(/* @vite-ignore */ "/src/shared/stores/viewer-store.ts");
      const tree = await import(/* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts");
      const store = window.__stores!.useViewerStore;
      const id = crypto.randomUUID();
      const groups = store.getState().namedGroupsByTeam[teamKey] ?? [];
      store.getState().setNamedGroups(teamKey, [...groups, { id, name, workspaceIds: [] }]);
      const rail = ` group:${id}`;
      const layout = viewer.defaultForegroundLayout({
        preset: "custom",
        root: tree.parseMosaicNode(root),
      });
      store.setState((s) => ({
        foregroundLayoutByRail: {
          ...s.foregroundLayoutByRail,
          [teamKey]: { ...s.foregroundLayoutByRail[teamKey], [rail]: layout },
        },
      }));
      return id;
    },
    [TEAM_KEY, name, root] as const,
  );

const TILE_KEYS = "/src/features/viewer/lib/tile-key-actions.ts";

const focusedTile = (page: Page) =>
  page.evaluate(
    async ([path, teamKey]) => (await import(/* @vite-ignore */ path)).focusedTileOf(teamKey),
    [TILE_KEYS, TEAM_KEY] as const,
  );

const focusTile = (page: Page, key: string) =>
  page.evaluate(
    async ([path, teamKey, key]) =>
      (await import(/* @vite-ignore */ path)).focusTileCell(teamKey, key),
    [TILE_KEYS, TEAM_KEY, key] as const,
  );

async function loadedOnce(page: Page, id: string) {
  await expect(page.locator(frameSelector(id))).toHaveCount(1);
  await expect(page.frameLocator(frameSelector(id)).locator("#in-frame")).toHaveText("1");
  const { key, inFrame } = await probeCounts(page, id);
  expect(inFrame, id).toBe(1);
  expect(await hostLoads(page, key), id).toBe(1);
}

test("⌃⌘N switches groups in one write, keeps a shared tile's node and returns focus @p0", async ({
  page,
}) => {
  const run = randomUUID().slice(0, 8);
  const [shared, first, second] = ["shared", "first", "second"].map((n) => `board-${run}-${n}`);
  await watchProbeLoads(page);
  for (const id of [shared, first, second]) await writeProbe(page, TEAM, id);
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);

  await makeGroup(
    page,
    "Morning",
    split("row", [leaf(dashboardKey(shared)), leaf(dashboardKey(first))]),
  );
  await makeGroup(
    page,
    "Review",
    split("row", [leaf(dashboardKey(shared)), leaf(dashboardKey(second))]),
  );

  await page.keyboard.press("Control+Meta+1");
  await loadedOnce(page, shared);
  await loadedOnce(page, first);
  await expect(page.getByRole("button", { name: "Group menu, Group: Morning" })).toBeVisible();

  // Focus the first group's own tile, and mark the shared tile's node.
  await focusTile(page, dashboardKey(first));
  await expect.poll(() => focusedTile(page)).toBe(dashboardKey(first));
  await bodyOf(page, shared).evaluate((el) => ((el as HTMLElement).dataset.groupMark = "kept"));
  const before = await bodyOf(page, shared).boundingBox();

  await page.keyboard.press("Control+Meta+2");
  await expect(page.getByRole("button", { name: "Group menu, Group: Review" })).toBeVisible();
  await loadedOnce(page, second);
  await expect(page.frameLocator(frameSelector(second)).locator("body")).toBeVisible();
  // The shared tile is the same node in the same place, and its frame loaded once.
  await expect(bodyOf(page, shared)).toHaveAttribute("data-group-mark", "kept");
  expect(await bodyOf(page, shared).boundingBox()).toEqual(before);
  await loadedOnce(page, shared);
  await expect(page.getByTestId("status-line")).toContainText("2 tiles");

  // Back to the first group: focus is on the tile it was on there.
  await page.keyboard.press("Control+Meta+1");
  await expect(page.getByRole("button", { name: "Group menu, Group: Morning" })).toBeVisible();
  await expect.poll(() => focusedTile(page)).toBe(dashboardKey(first));
});
