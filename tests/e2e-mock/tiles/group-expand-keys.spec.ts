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

test("⇧⌘M expands the focused tile of a group with no workspace and restores it @p0", async ({
  page,
}) => {
  const run = randomUUID().slice(0, 8);
  const [first, second] = ["first", "second"].map((n) => `board-${run}-${n}`);
  for (const id of [first, second]) await writeProbe(page, TEAM, id);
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

  await page.keyboard.press("Meta+Shift+m");
  await expect.poll(() => expandedCell(page)).toBe(dashboardKey(first));
  await page.keyboard.press("Meta+Shift+m");
  await expect.poll(() => expandedCell(page)).toBeNull();
});
