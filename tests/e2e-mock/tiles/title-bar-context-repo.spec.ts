// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * The title bar names the context repo alone, against the frontend mock backend's `?repos=edge`
 * world: the fixture repo `acme/widgets`, a remote repo whose name runs long and a local repo
 * with a bare slug. Each test switches repo through a real switcher row click, since the
 * Foreman opens the docs at every boot.
 *
 * `CI=1 PORT=<free port> pnpm test:e2e:mock tests/e2e-mock/tiles/title-bar-context-repo.spec.ts`
 */

const LONG = "acme/a-context-repo-with-a-deliberately-very-long-name-for-truncation";
const LONG_NAME = LONG.split("/")[1]!;
const DOCS_README = "getting-started/content/README.html";

async function boot(page: Page) {
  await page.goto("/?scenario=onboarded&repos=edge");
  await page.waitForFunction(() =>
    window.__stores?.useOrgStore.getState().orgs.some((o) => o.slug === "scratch"),
  );
}

async function openMenu(page: Page) {
  // The menu can swallow the first click while the app is still booting: retry the opening.
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId("org-switcher-row-acme/widgets")).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
}

/** Open the menu and click the repo's row; wait until that repo is the window's. */
async function switchTo(page: Page, slug: string) {
  await openMenu(page);
  await page.getByTestId(`org-switcher-row-${slug}`).click();
  await expect
    .poll(() => page.evaluate(() => window.__stores!.useOrgStore.getState().activeOrgSlug))
    .toBe(slug);
}

const trigger = (page: Page) => page.getByTestId("identity-menu-trigger");

test("the title shows the repo name alone, owner/repo in its tooltip @p0", async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId("identity-menu-org")).toHaveText("CodeSense Docs");

  await switchTo(page, "acme/widgets");
  await expect(page.getByTestId("identity-menu-org")).toHaveText("widgets");
  await expect(trigger(page)).toHaveAttribute("title", "acme/widgets");
  await expect(trigger(page)).toHaveAttribute("aria-label", "acme/widgets");
  await expect(page.getByTestId("identity-menu-team")).toHaveCount(0);
  await expect(trigger(page)).not.toContainText("/");
  await expect(trigger(page)).not.toContainText("default");

  // A local repo: its name and where it lives, never a missing remote. The machine's name
  // follows the engine's platform: "this Mac" on macOS, "this computer" elsewhere.
  await switchTo(page, "scratch");
  await expect(page.getByTestId("identity-menu-org")).toHaveText("scratch");
  await expect(trigger(page)).toHaveAttribute("title", /^scratch · this (Mac|computer)$/);
  const label = (await trigger(page).getAttribute("aria-label")) ?? "";
  expect(label).not.toMatch(/null|undefined|\//);
});

test("a long repo name truncates within the trigger and still shows in a narrow window @p1", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await boot(page);
  await switchTo(page, LONG);
  const name = page.getByTestId("identity-menu-org");
  await expect(name).toHaveText(LONG_NAME);
  await expect(name).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("title", LONG);
  const box = await trigger(page).boundingBox();
  expect(box!.width).toBeLessThanOrEqual(256);
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});

test("the switcher lists the user's repos only, and the Context nav reads no Team @p0", async ({
  page,
}) => {
  await boot(page);
  await switchTo(page, "acme/widgets");
  await openMenu(page);
  const menu = page.getByTestId("identity-menu-content");
  await expect(menu.getByTestId("org-switcher-row-codesense/docs")).toHaveCount(0);
  for (const slug of ["acme/widgets", LONG, "scratch"])
    await expect(menu.getByTestId(`org-switcher-row-${slug}`)).toBeVisible();
  await expect(menu.getByTestId(`org-switcher-row-${LONG}`)).toHaveAttribute("title", LONG);
  await expect(menu.getByTestId("org-switcher-current-dot")).toHaveCount(1);
  await expect(menu).not.toContainText("getting-started");
  await expect(menu).not.toContainText("CodeSense Docs");
  await expect(menu).not.toContainText("Read-only");
  await expect(menu).not.toContainText("All teams");
  await expect(menu.getByTestId("team-switcher-scratch-items")).toHaveText(/^Use my private items/);
  await page.keyboard.press("Escape");

  // The agent-context pivot in the Context nav.
  const pivot = page.getByTestId("agent-context-trigger");
  await expect(pivot).toBeVisible();
  await expect(pivot).toHaveText(/For agent/);
  expect(await pivot.textContent()).not.toMatch(/team/i);
  expect((await pivot.getAttribute("aria-label")) ?? "").not.toMatch(/team/i);
});

test("Help › CodeSense Documentation opens the docs page @p0", async ({ page }) => {
  await boot(page);
  await switchTo(page, "acme/widgets");
  // Close the boot's docs tabs, so the action is what opens the page.
  await page.evaluate(() => {
    const viewer = window.__stores!.useViewerStore.getState();
    for (const team of Object.keys(viewer.openTabs))
      if (team.startsWith("codesense/docs:")) viewer.closeAllTabs(team);
  });

  await page.evaluate(() => window.__stores!.useUiStore.setState({ commandPaletteOpen: true }));
  // Typed first, as a person does: unfiltered, the action rows sit past the list's visible cap.
  await page.getByRole("combobox", { name: /run an action/ }).fill("CodeSense Documentation");
  await page.getByRole("option", { name: /^CodeSense Documentation/ }).click();

  await expect
    .poll(() =>
      page.evaluate(() => {
        const { activeOrgSlug, activeTeamName } = window.__stores!.useOrgStore.getState();
        return window.__stores!.useViewerStore.getState().activeTab[
          `${activeOrgSlug}:${activeTeamName}`
        ];
      }),
    )
    .toMatch(new RegExp(`${DOCS_README.replace(/\./g, "\\.")}$`));
  // The window switched to the docs repo to show it.
  await expect(page.getByTestId("identity-menu-org")).toHaveText("CodeSense Docs");
});
