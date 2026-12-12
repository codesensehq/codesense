// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import {
  activeTeamKey,
  holdLayout,
  layoutRev,
  liveIn,
  showAgain,
  skipForemanLanding,
  writeLayout,
} from "./fixtures/app-layout";
import { hostLoads, probeCounts, watchProbeLoads, writeProbe } from "./fixtures/probe";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * One tile, one live place. A tile whose live body is in window 2 reads "Showing in window 2"
 * in window 1, over its skeleton, with Bring here and Go to window; only that tile's body
 * changes. Bring here moves the body first, and with no body move on main it is refused, so the
 * group file is unchanged. A second show of a group window 2 shows is refused with `shownIn`.
 */

const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;
const frameSelector = (id: string) => `iframe[src*="/${id}.html"]`;

test("a tile live in window 2 reads Showing in window 2, Bring here leaves the file unchanged, and a second show is refused @p0", async ({
  page,
}) => {
  const run = randomUUID().slice(0, 8);
  const [live, kept] = ["live", "kept"].map((n) => `board-${run}-${n}`);
  await watchProbeLoads(page);
  for (const id of [live, kept]) await writeProbe(page, TEAM, id);
  await page.goto("/?tiles=on");
  // A loaded machine can take more than the default 5 s to boot the mock app; a true hang still
  // fails here.
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(
    page,
    TEAM_KEY,
    split("row", [leaf(dashboardKey(live)), leaf(dashboardKey(kept))]),
  );
  for (const id of [live, kept]) {
    await expect(page.frameLocator(frameSelector(id)).locator("#in-frame")).toHaveText("1");
  }

  await liveIn(page, dashboardKey(live), "pane-2", 2);
  const tile = page.locator(`[data-tile-elsewhere="${dashboardKey(live)}"]`);
  await expect(tile.getByText("Showing in window 2")).toBeVisible();
  await expect(tile.getByRole("button", { name: "Bring here" })).toBeVisible();
  await expect(tile.getByRole("button", { name: "Go to window" })).toBeVisible();
  await expect(page.locator(frameSelector(live))).toHaveCount(0);
  // The other tile keeps its body: still one load.
  const { key, inFrame } = await probeCounts(page, kept);
  expect(inFrame).toBe(1);
  expect(await hostLoads(page, key)).toBe(1);

  const rev = await layoutRev(page, TEAM_KEY);
  await tile.getByRole("button", { name: "Bring here" }).click();
  await expect(tile.getByText("Showing in window 2")).toBeVisible();
  expect(await layoutRev(page, TEAM_KEY)).toBe(rev);

  // The group shown in window 2 too: a second show is refused with shownIn, naming window 2.
  expect(await showAgain(page, TEAM_KEY, "pane-2", 2)).toEqual({
    status: "refused",
    reason: "shownIn",
    message: "One workspace or group can't show in two windows at once.",
    fix: { windows: [2] },
  });
  expect(await layoutRev(page, TEAM_KEY)).toBe(rev);
});
