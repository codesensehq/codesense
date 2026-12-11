// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

/**
 * A file outside every context, opened by the person (here from the mock's pretend Downloads):
 * every viewer shows one "Not in your context" banner with Add to context. A type with no
 * preview from outside says so instead of drawing a broken viewer. Add to context copies the file
 * into the chosen team's content, says where it went, and the tile becomes the copy.
 */

const DOWNLOADS = "/Volumes/Shared/Downloads";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

async function openOutside(page: Page, path: string) {
  await page.evaluate(async (p) => {
    const mod = "/src/features/viewer/lib/open-person-file.ts";
    const { openPersonFile } = await import(/* @vite-ignore */ mod);
    await openPersonFile(p);
  }, path);
}

test("a file outside every context opens under the banner, and Add to context moves it in @p0", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?tiles=on");
  // Any team: the outside file opens in the active one.
  await expect
    .poll(() => activeTeamKey(page), { timeout: 60_000 })
    .toMatch(/^[^:]+\/[^:]+:(?!undefined$|null$)./);
  const shot = async (name: string) => {
    const path = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await testInfo.attach(name, { path, contentType: "image/png" });
  };
  const banner = page.locator("[data-not-in-context]:visible");
  const notes = () => page.locator("li:visible", { hasText: "Ship the browser bookmarks" });

  // A spreadsheet has no preview from outside: it says why, with no broken viewer.
  await openOutside(page, `${DOWNLOADS}/budget.xlsx`);
  await expect(banner, errors.join("\n")).toHaveCount(1);
  await expect(page.locator("[data-not-in-context-no-preview]:visible")).toContainText(
    "Add to context to view budget.xlsx",
  );
  await shot("banner-no-preview");

  // HTML shows as source, and its script never runs.
  await openOutside(page, `${DOWNLOADS}/landing.html`);
  await expect(banner).toContainText("Add to context to render");
  await expect(page.locator("[data-not-in-context-source]:visible")).toContainText(
    '<h1 id="title">Landing page</h1>',
  );
  await expect(page.locator("iframe:visible")).toHaveCount(0);
  await shot("banner-html-source");

  // A Markdown file previews under the banner.
  await openOutside(page, `${DOWNLOADS}/meeting-notes.md`);
  await expect(banner).toContainText("Not in your context");
  await expect(banner).toContainText(`${DOWNLOADS}/meeting-notes.md`);
  await expect(notes(), errors.join("\n")).toBeVisible();
  await shot("banner-markdown");

  // Add to context: pick a team; the tile becomes the copy, and the line says where it went.
  await banner.getByRole("button", { name: "Add to context" }).click();
  await page.locator("[data-add-to-team]").first().click();
  await expect(page.getByTestId("status-line")).toContainText("Added to");
  await expect(page.getByTestId("status-line")).toContainText("meeting-notes.md");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  await expect(notes()).toBeVisible();
  await shot("after-add-to-context");
});
