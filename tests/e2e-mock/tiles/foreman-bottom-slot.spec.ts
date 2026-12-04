// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * The Foreman workspace with the bottom slot on (`tilesBottomSlot`, as test builds have it): a
 * start lands on the Foreman in the slot, the slot is never hidden or squeezed under its floor,
 * and the Foreman's tile draws inside it. Nothing here skips the Foreman landing.
 */

/** The Foreman workspace's id, from the file the app and the backend read it from. */
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;
/** The slot's smallest height, as `bottom-slot.spec.ts` drives it. */
const SLOT_FLOOR = 160;

// The slot's setting is on whatever project runs this.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mock.tilesBottomSlot", "on"));
});

const landed = (page: Page) =>
  page.evaluate(() => {
    const stores = window.__stores;
    if (!stores) return { active: null, slot: false, shown: false };
    const s = stores.useViewerStore.getState();
    const { activeOrgSlug, activeTeamName } = stores.useOrgStore.getState();
    return {
      active: s.activeWorkspace[`${activeOrgSlug}:${activeTeamName}`] ?? null,
      slot: s.terminalLayout.bottomSlot === true,
      shown: s.terminalVisible,
    };
  });

const section = (page: Page) => page.getByTestId("terminal-section");

/** Whether `locator` draws inside the slot (tile bodies draw in a layer over the host, not in it). */
const inSlot = async (page: Page, locator: Locator) => {
  const box = (await locator.boundingBox())!;
  const slot = (await section(page).boundingBox())!;
  return box.y >= slot.y - 1 && box.y + box.height <= slot.y + slot.height + 1;
};

test("a start lands on the Foreman in the bottom slot, at least its floor tall, its tile inside @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect
    .poll(() => landed(page), { timeout: 60_000 })
    .toEqual({ active: FOREMAN, slot: true, shown: true });
  // The slot is there, never hidden or 0px.
  await expect(section(page)).toBeVisible();
  await expect
    .poll(async () => (await section(page).boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(SLOT_FLOOR - 1);
  // The Foreman's tile is drawn, running the Foreman, inside the slot.
  const body = page.locator(`[data-tile-body="${FOREMAN}"][data-tile-shown="true"]`);
  await expect(body).toBeVisible();
  await expect(body.getByRole("tab", { name: /Foreman/ })).toBeVisible();
  await expect.poll(() => inSlot(page, body)).toBe(true);
});
