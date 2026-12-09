// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Every tile group in a workspace always shows – Minimize, □ Maximize (⧉ Restore while it fills)
 * and × Close, at any width. The agent group under a workspace's header (its terminals and agents)
 * drops its Chat | CLI switch first when it is narrow; the three never fold into ⋯. □ fills the
 * area with the group, and ⧉ restores the layout.
 */

const AGENTS_TEAM = "acme/widgets:default";
const CONTENT = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SCRATCH = `${CONTENT}/scratch`;

/** The agents team's workspaces `content` (its agents' group, its agent shown) and `scratch`
 *  side by side. */
async function openWorkspaces(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(AGENTS_TEAM);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = window.__stores?.useViewerStore.getState();
        return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
      }),
    )
    .toBe(true);
  await holdLayout(page, AGENTS_TEAM);
  await share(page, 70);
  await expect(controls(page)).toBeVisible({ timeout: 30_000 });
  // Show its agent, whose tab carries the Chat | CLI switch.
  await frame(page).getByRole("tab", { name: "Manager" }).click();
  await expect(chatCli(page)).toBeVisible();
}

async function share(page: Page, percent: number) {
  const tree = { ...split("row", [leaf(CONTENT), leaf(SCRATCH)]), sizes: [percent, 100 - percent] };
  await page.evaluate(
    ([teamKey, tree]) =>
      window
        .__stores!.useViewerStore.getState()
        .commitForegroundTileTree(teamKey, tree as never, { gesture: "tile.open" }),
    [AGENTS_TEAM, tree] as const,
  );
}

/** The agent group's bar: the tab bar under `content`'s header. */
const frame = (page: Page) => page.locator(`[data-tile-frame="${CONTENT}"]`).first();
const controls = (page: Page) => frame(page).locator("[data-tile-controls]");
/** The group's header: –, the box and × live there, not in the tab row (SV-TW-331). */
const header = (page: Page) => frame(page).locator("[data-tile-group-header]");
const chatCli = (page: Page) => controls(page).getByRole("radiogroup", { name: "Chat or CLI" });
/** The expanded group's box, pressed: no chip says what is hidden. */
const chip = (page: Page) => page.locator('[data-tile-group-expand][aria-pressed="true"]');
const width = async (page: Page) => (await frame(page).boundingBox())?.width ?? 0;

/** –, the box (Restore while `maximized`) and × all show, in that order, in the group's header. */
async function expectThree(page: Page, maximized = false) {
  const cluster = header(page);
  const buttons = [
    cluster.getByRole("button", { name: "Minimize tile group" }),
    cluster.getByRole("button", { name: maximized ? "Restore tile group" : "Maximize tile group" }),
    cluster.getByRole("button", { name: /^(Close|Unsaved)/ }).last(),
  ];
  const xs: number[] = [];
  for (const button of buttons) {
    await expect(button).toBeVisible();
    xs.push((await button.boundingBox())!.x);
  }
  expect(xs).toEqual([...xs].sort((a, b) => a - b));
  const box = (await frame(page).boundingBox())!;
  const last = (await buttons[2]!.boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(box.x + box.width + 1);
}

test("a narrow agent group in a workspace keeps –, □ and × and drops Chat | CLI first @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openWorkspaces(page);

  // Wide: the switch and the three buttons.
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(420);
  await expectThree(page);
  await expect(chatCli(page)).toBeVisible();

  // Narrow: the switch goes, the three stay.
  await share(page, 20);
  await expect.poll(() => width(page)).toBeLessThan(420);
  await expectThree(page);
  await expect(chatCli(page)).toHaveCount(0);
});

test("□ on a workspace's agent group fills the area, and ⧉ restores it @p0", async ({ page }) => {
  test.setTimeout(150_000);
  await openWorkspaces(page);
  await share(page, 30);
  const scratch = page.locator(`[data-tile-frame="${SCRATCH}"]`).first();
  await expect(scratch).toBeVisible();
  await expect.poll(() => width(page)).toBeLessThan(700);
  const before = await width(page);

  await header(page).getByRole("button", { name: "Maximize tile group" }).click();
  await expect(chip(page)).toBeVisible();
  await expect(scratch).toBeHidden();
  await expect.poll(() => width(page)).toBeGreaterThan(before * 1.5);
  await expectThree(page, true);
  await expect(header(page).getByRole("button", { name: "Restore tile group" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await header(page).getByRole("button", { name: "Restore tile group" }).click();
  await expect(chip(page)).toHaveCount(0);
  await expect(scratch).toBeVisible();
  await expect.poll(() => width(page)).toBeLessThan(before + 2);
  await expectThree(page);
});
