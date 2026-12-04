// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * The open-work strip from the keyboard and a screen reader, with tiles on (`?tiles=on`): chips are
 * buttons in tab order, named with their key and mark, the showing item is the current page, an
 * empty slot is skipped by Tab, "+N" is a menu button that opens with the keyboard, walks with
 * the arrows and closes with Esc, and the strip passes axe.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

async function openStrip(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(page.getByRole("navigation", { name: "Open work" })).toBeVisible();
}

/** Opens `count` more scratch workspaces in the team, after the ones already open. */
const openScratches = (page: Page, count: number) =>
  page.evaluate(
    ([teamKey, count]) => {
      const store = window.__stores!.useViewerStore;
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            ...Array.from({ length: count }, (_, i) => ({
              id: `generic:/mock/scratch/s${i + 1}`,
              kind: "generic",
              name: `s${i + 1}`,
              cwd: `/mock/scratch/s${i + 1}`,
              status: "ready",
            })),
          ] as never,
        },
      }));
    },
    [TEAM_KEY, count] as const,
  );

/** Tab to the next control: WebKit, like Safari, needs ⌥ for buttons. */
const tabKey = (browserName: string) => (browserName === "webkit" ? "Alt+Tab" : "Tab");

const focusedChip = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("data-strip-chip") ?? null);

const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
  violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);

test("chips are named buttons in tab order and the showing item is the current page @p0", async ({
  page,
  browserName,
}) => {
  await openStrip(page);
  const strip = page.getByRole("navigation", { name: "Open work" });
  const chips = strip.locator("[data-strip-chip]");
  await expect(chips).toHaveCount(4);
  // Each name holds the item's key; exactly one chip is the current page.
  for (const name of await chips.evaluateAll((els) =>
    els.map((el) => el.getAttribute("aria-label")),
  ))
    expect(name).toMatch(/^.+, (⌘|Ctrl\+)\d(, .+)?$/);
  await expect(strip.locator('[data-strip-chip][aria-current="page"]')).toHaveCount(1);

  // Tab walks chip to chip, past each chip's close button.
  const ids = await chips.evaluateAll((els) => els.map((el) => el.getAttribute("data-strip-chip")));
  await chips.first().focus();
  for (const id of ids.slice(1)) {
    await page.keyboard.press(tabKey(browserName));
    expect(await focusedChip(page)).toBe(id);
  }

  // Enter on a chip shows its item.
  await chips.nth(2).focus();
  await page.keyboard.press("Enter");
  await expect(chips.nth(2)).toHaveAttribute("aria-current", "page");

  const axe = await new AxeBuilder({ page })
    .include('[data-testid="open-work-strip"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(listed(axe.violations)).toEqual([]);
});

test("an empty slot is skipped by Tab and read as an empty slot @p0", async ({
  page,
  browserName,
}) => {
  await openStrip(page);
  const strip = page.getByRole("navigation", { name: "Open work" });
  const chips = strip.locator("[data-strip-chip]");
  const ids = await chips.evaluateAll((els) => els.map((el) => el.getAttribute("data-strip-chip")));
  // The second chip closes with Delete; its slot shows empty.
  await chips.nth(1).focus();
  await page.keyboard.press("Delete");
  await expect(strip.locator(`[data-strip-chip="${ids[1]}"]`)).toHaveCount(0);
  await expect(strip.getByText("Slot 2, empty")).toHaveCount(1);

  await chips.first().focus();
  await page.keyboard.press(tabKey(browserName));
  expect(await focusedChip(page)).toBe(ids[2]);
});

test('"+N" is a menu button: the keyboard opens it, the arrows walk it, Esc closes it @p0', async ({
  page,
}) => {
  await openStrip(page);
  // Four open, eight more: nine numbers and "+3".
  await openScratches(page, 8);
  const strip = page.getByRole("navigation", { name: "Open work" });
  await expect(strip.locator("[data-strip-chip]")).toHaveCount(9);
  const more = strip.getByRole("button", { name: "3 more open items" });
  await expect(more).toHaveAttribute("aria-haspopup", "menu");

  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .include('[role="menu"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(listed(axe.violations)).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
});
