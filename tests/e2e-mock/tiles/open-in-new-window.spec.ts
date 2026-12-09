// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Open in New Window from the webview's side, with tiles on (`?tiles=on`). The mock has no window
 * registry: its `window_open` answers what `?windowOpen=<answer>` names and keeps each call's
 * arguments (`src/app/mock/handlers/window-open.ts`). The palette offers the team's Home, and its
 * row asks for Home's file once; `{opened}` and `{focused}` toast nothing, `{refused}` shows the
 * dirty text and `{timedOut}` the couldn't-open text. No saved layout is offered: they are
 * workspaces now.
 */

// The agents world's team, the mock's own context repo.
const TEAM_KEY = "acme/widgets:default";

/** The file `window_open` should name for the team's Home: its flat foreground's. */
const homeFile = (page: Page) =>
  page.evaluate(async (teamKey) => {
    const client = await import(/* @vite-ignore */ "/src/shared/stores/layout-store-client.ts");
    const { org, file } = await client.layoutFileRef({
      kind: "foreground",
      teamKey,
      railKey: null,
    });
    return { repo: org as string, layoutRef: file.id as string, name: "Home" };
  }, TEAM_KEY);

const opens = (page: Page) =>
  page.evaluate(() => [...((window as { __mockWindowOpens?: unknown[] }).__mockWindowOpens ?? [])]);

async function openApp(page: Page, answer: string) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?agents=team&tiles=on&windowOpen=${answer}`);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(page.getByRole("navigation", { name: "Open work" })).toBeVisible();
  return homeFile(page);
}

async function openPalette(page: Page) {
  await page.evaluate(() => window.__stores!.useUiStore.setState({ commandPaletteOpen: true }));
}

const fromPalette = async (page: Page) => {
  await openPalette(page);
  await page.getByRole("option", { name: /^Open Home in New Window/ }).click();
};

// The world's own toasts (a file listing the mock can't serve) are not this feature's.
const OURS = /couldn’t open in a new window|unsaved edit|already moving/;
const toasts = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: OURS });

for (const answer of ["opened", "focused"]) {
  test(`the palette's row asks for Home's file once; {${answer}} toasts nothing @p1`, async ({
    page,
  }) => {
    const file = await openApp(page, answer);
    await fromPalette(page);
    await expect.poll(() => opens(page)).toEqual([file]);
    await page.waitForTimeout(300);
    await expect(toasts(page)).toHaveCount(0);
  });
}

test("the palette offers Home only, and no group menu shows @p1", async ({ page }) => {
  await openApp(page, "opened");
  await expect(page.locator("[data-group-menu]")).toHaveCount(0);
  await openPalette(page);
  await expect(page.getByRole("option", { name: /^Open Home in New Window/ })).toHaveCount(1);
  await expect(page.getByRole("option", { name: /^Open .* in New Window/ })).toHaveCount(1);
});

test("{refused} shows the dirty text @p1", async ({ page }) => {
  await openApp(page, "refused");
  await fromPalette(page);
  await expect(toasts(page)).toContainText(
    "content has an unsaved edit; finish or discard it first",
  );
  await expect(toasts(page)).toHaveCount(1);
});

test("{timedOut} shows the couldn't open text @p1", async ({ page }) => {
  await openApp(page, "timedOut");
  await fromPalette(page);
  await expect(toasts(page)).toContainText("Home couldn’t open in a new window");
  await expect(toasts(page)).toHaveCount(1);
});
