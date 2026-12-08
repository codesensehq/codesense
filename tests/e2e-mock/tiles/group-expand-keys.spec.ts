// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { devices, expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { writeProbe } from "./fixtures/probe";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A team's named group of tiles with no workspace open, in the app with tiles on: ⇧⌘M expands the
 * focused tile and a second press restores it. The group's keys act on its tiles, so they must
 * not wait for a focused workspace.
 */

const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;
// The group keys are macOS only: both engines run as a Mac's.
test.use({ userAgent: devices["Desktop Safari"].userAgent });

const TILE_KEYS = "/src/features/viewer/lib/tile-key-actions.ts";

const expandedCell = (page: Page) =>
  page.evaluate(async () => {
    const mod = await import(/* @vite-ignore */ "/src/shared/stores/tile-expand.ts");
    const byTeam = mod.useTileExpand.getState().byTeam;
    return Object.values(byTeam).find((e) => e != null)?.cell ?? null;
  });

/** A named group of two dashboard tiles in a team with no workspace open, shown, with the first
 *  tile focused. A third dashboard is written too, for a test to add as a tab. */
async function openGroup(page: Page) {
  const run = randomUUID().slice(0, 8);
  const [first, second, third] = ["first", "second", "third"].map((n) => `board-${run}-${n}`);
  for (const id of [first, second, third]) await writeProbe(page, TEAM, id);
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);

  await page.evaluate(
    async ([teamKey, root]) => {
      const viewer = await import(/* @vite-ignore */ "/src/shared/stores/viewer-store.ts");
      const tree = await import(/* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts");
      const store = window.__stores!.useViewerStore;
      const id = crypto.randomUUID();
      store.getState().setNamedGroups(teamKey, [{ id, name: "Morning", workspaceIds: [] }]);
      const layout = viewer.defaultForegroundLayout({
        preset: "custom",
        root: tree.parseMosaicNode(root),
      });
      store.setState((s) => ({
        foregroundLayoutByRail: {
          ...s.foregroundLayoutByRail,
          [teamKey]: { ...s.foregroundLayoutByRail[teamKey], [` group:${id}`]: layout },
        },
      }));
    },
    [TEAM_KEY, split("row", [leaf(dashboardKey(first)), leaf(dashboardKey(second))])] as const,
  );
  await page.keyboard.press("Control+Meta+1");
  await expect(page.getByRole("button", { name: "Group menu, Group: Morning" })).toBeVisible();
  await page.evaluate(
    async ([path, teamKey, key]) =>
      (await import(/* @vite-ignore */ path)).focusTileCell(teamKey, key),
    [TILE_KEYS, TEAM_KEY, dashboardKey(first)] as const,
  );
  return { first: dashboardKey(first), third: dashboardKey(third) };
}

/** The shown tab of tile `cell`: its own key until a tab is added. */
const shownTab = (page: Page, cell: string) =>
  page.evaluate(
    async ([path, teamKey, cell]) => {
      const mod = await import(/* @vite-ignore */ path);
      const tabs = mod.useTileCellTabs.getState().byTeam[teamKey]?.get(cell);
      return tabs?.active ?? cell;
    },
    ["/src/shared/stores/tile-cell-tabs.ts", TEAM_KEY, cell] as const,
  );

test("⇧⌘M expands the focused tile of a group with no workspace and restores it @p0", async ({
  page,
}) => {
  const { first } = await openGroup(page);
  await page.keyboard.press("Meta+Shift+m");
  await expect.poll(() => expandedCell(page)).toBe(first);
  await page.keyboard.press("Meta+Shift+m");
  await expect.poll(() => expandedCell(page)).toBeNull();
});

test("⇧⌘[ and ⇧⌘] step the focused tile's tabs in a group with no workspace, wrapping @p0", async ({
  page,
}) => {
  const { first, third } = await openGroup(page);
  await page.evaluate(
    async ([path, teamKey, cell, key]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ path);
      type Tabs = { keys: string[]; active: string };
      useTileCellTabs
        .getState()
        .update(teamKey, (byCell: Map<string, Tabs>) =>
          new Map(byCell).set(cell, { keys: [cell, key], active: key }),
        );
    },
    ["/src/shared/stores/tile-cell-tabs.ts", TEAM_KEY, first, third] as const,
  );
  await expect.poll(() => shownTab(page, first)).toBe(third);

  await page.keyboard.press("Meta+Shift+BracketLeft");
  await expect.poll(() => shownTab(page, first)).toBe(first);
  // Wraps at the start, then steps forward again.
  await page.keyboard.press("Meta+Shift+BracketLeft");
  await expect.poll(() => shownTab(page, first)).toBe(third);
  await page.keyboard.press("Meta+Shift+BracketRight");
  await expect.poll(() => shownTab(page, first)).toBe(first);
});
