// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { TEAM_KEY } from "./fixtures/file-tiles";

/**
 * With main a slot there is no app-wide top bar, whether the nav is open or collapsed. Collapsed,
 * the window's corner holds what the nav header held for the window: on macOS the traffic lights'
 * clearance, then one button that opens the nav again. The top-left group's header starts past
 * it, so nothing sits under the traffic lights. Each state is attached as a screenshot, in light
 * and dark.
 */

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
    // macOS, whose Overlay title bar puts the traffic lights over the window's top-left.
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });
  });
});

/** Opens a story workspace in main, so its tile and header are the top-left group. */
async function openStoryWorkspace(page: Page) {
  await page.evaluate(() => {
    const stores = window.__stores!;
    const { activeOrgSlug, activeTeamName } = stores.useOrgStore.getState();
    const teamKey = `${activeOrgSlug}:${activeTeamName}`;
    const id = "story:431";
    stores.useViewerStore.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [teamKey]: [
          ...(s.workspaces[teamKey] ?? []),
          {
            id,
            kind: "story",
            storyId: "431",
            storyTitle: "Export the client portal",
            name: "Export the client portal",
            cwd: "",
          } as never,
        ],
      },
      activeWorkspace: { ...s.activeWorkspace, [teamKey]: id },
    }));
  });
  await expect(page.getByRole("toolbar", { name: "Workspace header" })).toBeVisible();
}

async function openMain(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript((t) => window.localStorage.setItem("theme", t), scheme);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
}

const setNavCollapsed = (page: Page, collapsed: boolean) =>
  page.evaluate(
    ([teamKey, on]) =>
      window.__stores!.useViewerStore.setState((s) => ({
        navCollapsed: { ...s.navCollapsed, [teamKey as string]: on as boolean },
      })),
    [TEAM_KEY, collapsed] as const,
  );

for (const scheme of ["light", "dark"] as const) {
  test(`a collapsed nav brings back no top bar; the corner clears the traffic lights and opens the nav (${scheme}) @p1`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await openMain(page, scheme);
    await openStoryWorkspace(page);
    // The window's top, as a screenshot attached to the run.
    const shot = async (name: string) => {
      const path = testInfo.outputPath(`${name}-${scheme}.png`);
      await page.screenshot({ path, clip: { x: 0, y: 0, width: 1280, height: 220 } });
      await testInfo.attach(`${name}-${scheme}`, { path, contentType: "image/png" });
    };

    // Open: the nav header holds the window's items, and there is no row above main.
    await setNavCollapsed(page, false);
    await expect(page.getByTestId("nav-window-bar")).toBeVisible();
    await expect(page.getByTestId("title-bar")).toHaveCount(0);
    await expect(page.getByTestId("window-corner")).toHaveCount(0);
    await shot("expanded");

    // Collapsed: still no row, and the corner sits at the window's top-left.
    await setNavCollapsed(page, true);
    const corner = page.getByTestId("window-corner");
    await expect(corner).toBeVisible();
    await expect(page.getByTestId("title-bar")).toHaveCount(0);
    const box = (await corner.boundingBox())!;
    expect(box.y).toBeLessThan(2);
    expect(box.x).toBeLessThan(4);
    // The top-left group's header starts past the corner: nothing of it sits under it.
    const header = page.locator("[data-window-corner] > :first-child").first();
    await expect(header).toBeVisible();
    const firstContent = await header.evaluate((el) => {
      const kids = [...el.children].filter((c) => c.getClientRects().length > 0);
      return Math.min(...kids.map((c) => c.getBoundingClientRect().left));
    });
    expect(firstContent).toBeGreaterThanOrEqual(box.x + box.width - 1);
    await shot("collapsed");

    // The corner's button opens the nav again, and the corner goes.
    await page.getByTestId("window-corner-show-nav").click();
    await expect(page.getByTestId("nav-window-bar")).toBeVisible();
    await expect(corner).toHaveCount(0);
  });
}
