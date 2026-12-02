// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey } from "./fixtures/app-layout";

/**
 * The group menu from the keyboard and a screen reader, with tiles on (`?tiles=on`): its button
 * opens a menu, the arrows walk it, Enter shows a group, Esc closes it and gives focus back to the
 * button, the only group's refused Delete is announced, and the open menu passes axe.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
  violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);

/** Makes a named group through the store's write of the window's named groups. */
const makeGroup = (page: Page, name: string) =>
  page.evaluate(
    ([teamKey, name]) => {
      const store = window.__stores!.useViewerStore.getState();
      const groups = store.namedGroupsByTeam[teamKey] ?? [];
      store.setNamedGroups(teamKey, [
        ...groups,
        { id: crypto.randomUUID(), name, workspaceIds: [] },
      ]);
    },
    [TEAM_KEY, name] as const,
  );

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(page.getByRole("navigation", { name: "Open work" })).toBeVisible();
}

test("the group menu walks with the keyboard, shows a group with Enter and passes axe @p0", async ({
  page,
}) => {
  await openApp(page);
  await makeGroup(page, "Morning");
  const button = page.locator("[data-group-menu]");
  await expect(button).toHaveAttribute("aria-haspopup", "menu");

  await button.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Group menu" });
  await expect(menu).toBeVisible();
  const items = menu.locator('[role="menuitem"], [role="menuitemradio"]');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .include('[role="menu"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(listed(axe.violations)).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();

  // Enter on the group's row shows it.
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("menuitemradio", { name: /Morning/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Group menu, Group: Morning" })).toBeVisible();
});

test("the only group's Delete is refused, stays in the menu and is announced @p0", async ({
  page,
}) => {
  await openApp(page);
  await makeGroup(page, "Morning");
  const button = page.locator("[data-group-menu]");
  await button.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Group menu" });
  await menu.getByRole("menuitemradio", { name: /Morning/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Group menu, Group: Morning" })).toBeVisible();

  await page.locator("[data-group-menu]").focus();
  await page.keyboard.press("Enter");
  const refused = menu.getByRole("menuitem", { name: "Can't delete the only group" });
  await expect(refused).toHaveAttribute("aria-disabled", "true");
  await refused.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(page.getByRole("status", { name: "status line" })).toContainText(
    "Can't delete the only group",
  );
});
