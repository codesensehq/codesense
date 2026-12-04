// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * The Foreman workspace, with tiles on (`?tiles=on`): a start lands on it, focused in the bottom
 * pane and running the Foreman; nothing offers to close, end or delete it; the identity menu's
 * Foreman item shows it; and a Foreman that can't start (`?foreman=fails`) says why on the
 * workspace's setup line, with Retry and the setup guide.
 */

const FOREMAN = "ws:foreman--home";

const viewer = (page: Page) =>
  page.evaluate(() => {
    const stores = window.__stores;
    if (!stores)
      return { teamKey: "", active: null, open: [], terminalVisible: false, layoutMode: "" };
    const s = stores.useViewerStore.getState();
    const { activeOrgSlug, activeTeamName } = stores.useOrgStore.getState();
    const teamKey = `${activeOrgSlug}:${activeTeamName}`;
    return {
      teamKey,
      active: s.activeWorkspace[teamKey] ?? null,
      open: (s.workspaces[teamKey] ?? []).map((w: { id: string }) => w.id),
      terminalVisible: s.terminalVisible,
      layoutMode: s.layoutMode,
    };
  });

async function start(page: Page, search = "") {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?tiles=on${search}`);
  await expect.poll(async () => (await viewer(page)).active, { timeout: 60_000 }).toBe(FOREMAN);
}

test("a start lands on the Foreman workspace, focused and shown in the bottom pane @p0", async ({
  page,
}) => {
  await start(page);
  const v = await viewer(page);
  expect(v.open).toContain(FOREMAN);
  expect(v.terminalVisible || v.layoutMode === "console").toBe(true);
  const chip = page.locator(`[data-strip-chip="${FOREMAN}"]`);
  await expect(chip).toBeVisible();
  // Its tab runs the Foreman.
  await expect(page.getByRole("tab", { name: /Foreman/ }).first()).toBeVisible();
});

test("nothing offers to close, end or delete it @p0", async ({ page }) => {
  await start(page);
  const strip = page.getByRole("navigation", { name: "Open work" });
  const chip = strip.locator(`[data-strip-chip="${FOREMAN}"]`);
  await chip.hover();
  await expect(strip.getByRole("button", { name: /^Close Foreman/ })).toHaveCount(0);
  await chip.focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+Shift+W");
  await page.keyboard.press("ControlOrMeta+Shift+Backspace");
  await expect(chip).toBeVisible();
  expect((await viewer(page)).open).toContain(FOREMAN);
  // Its menu still renames and duplicates it, and offers no Close or Delete.
  await chip.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: /^(Close|Delete|End|Hide)\b/ })).toHaveCount(0);
});

test("the identity menu's Foreman item shows it from another workspace @p0", async ({ page }) => {
  await start(page);
  const teamKey = (await viewer(page)).teamKey;
  await page.evaluate(async (team) => {
    const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
    await app.newNamedWorkspace(team, { name: "Elsewhere" });
  }, teamKey);
  await expect.poll(async () => (await viewer(page)).active).not.toBe(FOREMAN);
  await page.getByTestId("identity-menu-trigger").click();
  await page.getByTestId("identity-menu-foreman").click();
  await expect.poll(async () => (await viewer(page)).active).toBe(FOREMAN);
});

test("a Foreman that can't start says why on its setup line, with Retry and the setup guide @p0", async ({
  page,
}) => {
  await start(page, "&foreman=fails");
  await expect(page.getByText("Claude isn't installed").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Setup guide" })).toBeVisible();
});
