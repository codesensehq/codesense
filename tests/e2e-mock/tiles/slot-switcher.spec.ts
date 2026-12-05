// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { slotRoot } from "./fixtures/slot-root";
import { sessionCalls, sessions, watchIpc } from "./fixtures/slot-sessions";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * A slot beside main is just tiles: its top-left tile's tab row leads with ▾, naming the workspace
 * the slot shows; with none bound, the row reads "Pick a workspace" over the empty state. ▾ opens
 * the picker below it; a pick shows that workspace in the slot. ⌘K's "‹Area› pane: change
 * workspace…" opens the same picker. The open picker passes axe. (Which tile of a split leads
 * with ▾ is `switcherTileOf`'s, tested on its own.) Bottom gets ▾ only beside main's slot; right always does.
 * Hiding bottom (⌘\) leaves only the shared reopen edge, no ▾, its workspace and terminals kept.
 */

const TEAM_KEY = "acme/widgets:default";

const AREAS = [
  { area: "right", Area: "Right", flags: ["mock.tilesRightSlot"] },
  { area: "bottom", Area: "Bottom", flags: ["mock.tilesBottomSlot", "mock.tilesMainWorkspace"] },
] as const;

const SLOT_AREAS = "/src/features/shell/slots/slot-areas.ts";

const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
  violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);

for (const { area, Area, flags } of AREAS) {
  test.describe(`${Area}`, () => {
    test.beforeEach(async ({ page }) => {
      await skipForemanLanding(page);
      await page.addInitScript(
        (flags) => {
          for (const flag of flags) localStorage.setItem(flag, "on");
        },
        flags as unknown as string[],
      );
    });

    const root = (page: Page) => slotRoot(page, area);
    const switcher = (page: Page) => root(page).locator("[data-area-switcher]");
    const picker = (page: Page) => page.locator(`[data-area-switcher-picker="${area}"]`);

    async function open(page: Page) {
      await page.setViewportSize({ width: 1600, height: 950 });
      await page.goto("/?agents=team&tiles=on");
      await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
      // Unbound, right starts on its reopen edge: showing it draws its empty row, led by ▾.
      const edge = page.getByRole("button", { name: /^Expand right area/ });
      if (area === "right") await edge.click();
      await expect(switcher(page)).toBeVisible();
    }

    /** Shows the first workspace the picker offers that the slot isn't showing. */
    async function pickOther(page: Page) {
      await switcher(page).click();
      const option = picker(page)
        .locator("[role=option]:not([aria-disabled=true]):not([aria-selected=true])")
        .first();
      await expect(option).toBeVisible();
      const id = await option.getAttribute("data-slot-picker-row");
      await option.click();
      await expect(picker(page)).toHaveCount(0);
      await expect(switcher(page)).toHaveAccessibleName(
        new RegExp(`^${Area} pane: .* workspace\\. Change workspace$`),
      );
      return id;
    }

    test(`${area}: ▾ leads the top-left tile's row and opens the picker below it; a pick shows the workspace there @p0`, async ({
      page,
    }) => {
      await open(page);
      await expect(switcher(page)).toHaveCount(1);
      await expect(switcher(page)).toHaveAccessibleName(new RegExp(`^${Area} pane: `));
      // No label beside the slot: ▾ is its only switcher.
      await expect(page.locator("[data-slot-label]")).toHaveCount(0);

      await switcher(page).click();
      await expect(picker(page)).toBeVisible();
      const pickerBox = (await picker(page).boundingBox())!;
      const triggerBox = (await switcher(page).boundingBox())!;
      expect(pickerBox.y).toBeGreaterThanOrEqual(triggerBox.y + triggerBox.height - 1);
      await picker(page).evaluate(async (el) => {
        await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished));
      });
      const axe = await new AxeBuilder({ page })
        .include(`[data-area-switcher-picker="${area}"]`)
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(listed(axe.violations)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(picker(page)).toHaveCount(0);
      await expect(switcher(page)).toBeFocused();

      const id = await pickOther(page);
      expect(id).not.toBeNull();
      // ▾ now leads a tab row of the workspace's own tiles.
      await expect(root(page).locator("[data-tile-host]").first()).toBeVisible();
      await expect(switcher(page)).toHaveCount(1);
    });

    test(`${area}: ⌘K's "${Area} pane: change workspace…" opens the same picker @p0`, async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(() => window.__stores!.useUiStore.getState().setCommandPaletteOpen(true));
      await page.keyboard.type(`${Area} pane: change`);
      await page
        .getByRole("option", { name: new RegExp(`${Area} pane: change workspace`) })
        .click();
      await expect(page.getByRole("combobox", { name: "Find a workspace" })).toBeFocused();
      await expect(picker(page)).toBeVisible();
    });

    if (area === "bottom") {
      test("bottom: ⌘\\ hides it to the shared reopen edge alone, workspace and terminals kept; reopening brings ▾ back @p0", async ({
        page,
      }) => {
        await open(page);
        await pickOther(page);
        const bound = () =>
          page.evaluate(
            async (module) =>
              (await import(/* @vite-ignore */ module)).useSlotAreas.getState().bindings.bottom ??
              null,
            SLOT_AREAS,
          );
        const edge = page.getByRole("button", { name: /^Expand bottom slot/ });
        const before = await sessions(page, TEAM_KEY);
        const scope = await bound();
        expect(scope).not.toBeNull();
        await watchIpc(page);

        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press("ControlOrMeta+Backslash");
        // Hidden, only the reopen edge draws: no ▾, name or label.
        await expect(edge).toBeVisible();
        await expect(edge).toHaveAttribute("aria-expanded", "false");
        await expect(switcher(page)).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^Bottom pane:/ })).toHaveCount(0);
        await expect(page.locator("[data-slot-label]")).toHaveCount(0);
        expect(await bound()).toBe(scope);
        expect(await sessions(page, TEAM_KEY)).toEqual(before);

        await page.keyboard.press("ControlOrMeta+Backslash");
        await expect(switcher(page)).toHaveCount(1);
        await expect(switcher(page)).toBeVisible();
        expect(await bound()).toBe(scope);
        expect(await sessions(page, TEAM_KEY)).toEqual(before);
        expect(await sessionCalls(page)).toEqual([]);
      });
    }
  });
}
