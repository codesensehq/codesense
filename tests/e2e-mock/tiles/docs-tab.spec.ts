// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  cellTabs,
  docKey,
  longMarkdown,
  openFileTiles,
  pressMod,
  serveHtmlFrames,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * The docs open as an ordinary HTML file tab of the tiles, with no window switch. A link to
 * another docs page replaces the page in the same tab, ‹ › in the docs' own top nav and ⌘[ / ⌘]
 * with the page focused step that tab's history, and a closed docs tab reopens at the README.
 * The pages are the docs' own `_shared/nav.js` on the app server's whole page shim.
 */

const NAV = readFileSync(
  join(process.cwd(), "codesense-docs/getting-started/content/_shared/nav.js"),
  "utf8",
);
const PAGES: Record<string, string> = {
  "README.html": `<h1>Docs home</h1><a id="start" href="guide.html">Start here</a>`,
  "guide.html": `<h1>Guide page</h1><a id="next" href="tour.html">Take the tour</a>`,
  "tour.html": `<h1>Tour page</h1>`,
};
const pageHtml = (file: string) =>
  `<nav class="cs-topnav" data-cs-nav></nav>${PAGES[file] ?? "<h1>Missing</h1>"}<script>${NAV}</script>`;

const GUIDE = docKey("notes.md");
const OTHER = docKey("other.md");
const FILES = {
  "notes.md": longMarkdown("Notes", "lanterns", 5),
  "other.md": longMarkdown("Other", "harbours", 5),
};
const README = docKey("README.html");

async function open(page: Page) {
  test.setTimeout(120_000);
  await openFileTiles(page, split("row", [leaf(GUIDE), leaf(OTHER)]), FILES, {
    before: () => serveHtmlFrames(page, pageHtml, { fullShim: true }),
  });
  await expect(page.getByText("Paragraph 1 about lanterns.").first()).toBeVisible({
    timeout: 30_000,
  });
}

/** Help ▸ CodeSense Documentation: the action the menu and the identity menu run. */
const helpDocs = (page: Page) =>
  page.evaluate(async () => {
    const { openCodesenseDocs } = await import(
      /* @vite-ignore */ "/src/features/org/lib/codesense-docs-landing.ts"
    );
    return openCodesenseDocs() as boolean;
  });

/** The keys of the docs tabs open anywhere in the tiles. */
const docsTabs = async (page: Page) =>
  Object.values(await cellTabs(page))
    .flat()
    .filter((key) => key.startsWith(`doc:${TEAM_KEY}/`) && key.endsWith(".html"));

const docsFrame = (page: Page) =>
  page.frameLocator('[data-tile-body][data-tile-shown="true"] iframe[src*=".html"]');

const closeTab = (page: Page, key: string) =>
  page.evaluate(
    async ([keys, teamKey, key]) => {
      const { closeKeyInTiles } = await import(/* @vite-ignore */ keys);
      return closeKeyInTiles(teamKey, key) as boolean;
    },
    [STORES.keys, TEAM_KEY, key] as const,
  );

test("Help opens the docs README as one HTML tab, and a second Help focuses it @p0", async ({
  page,
}) => {
  await open(page);
  expect(await helpDocs(page)).toBe(true);
  await expect.poll(() => docsTabs(page)).toEqual([README]);
  await expect(docsFrame(page).getByRole("heading", { name: "Docs home" })).toBeVisible({
    timeout: 30_000,
  });
  expect(await helpDocs(page)).toBe(true);
  expect(await docsTabs(page)).toEqual([README]);
});

test("a link between docs pages replaces the page in the tab, and ‹ › and ⌘[ step its history @p0", async ({
  page,
}) => {
  await open(page);
  await helpDocs(page);
  const frame = docsFrame(page);
  await expect(frame.getByRole("heading", { name: "Docs home" })).toBeVisible({ timeout: 30_000 });
  // First open: nothing to go back to.
  await expect(frame.getByRole("button", { name: "Back" })).toBeDisabled();

  await frame.locator("#start").click();
  await expect(frame.getByRole("heading", { name: "Guide page" })).toBeVisible({ timeout: 30_000 });
  expect(await docsTabs(page)).toEqual([docKey("guide.html")]);
  await expect(frame.getByRole("button", { name: "Back" })).toBeEnabled();
  await expect(frame.getByRole("button", { name: "Forward" })).toBeDisabled();

  await frame.getByRole("button", { name: "Back" }).click();
  await expect(frame.getByRole("heading", { name: "Docs home" })).toBeVisible({ timeout: 30_000 });
  expect(await docsTabs(page)).toEqual([README]);
  await expect(frame.getByRole("button", { name: "Forward" })).toBeEnabled();

  await frame.getByRole("button", { name: "Forward" }).click();
  await expect(frame.getByRole("heading", { name: "Guide page" })).toBeVisible({ timeout: 30_000 });

  // With the page focused, ⌘[ goes back and ⌘] forward, and the app's own context keys stay out.
  await frame.getByRole("heading", { name: "Guide page" }).click();
  await pressMod(page, "[");
  await expect(frame.getByRole("heading", { name: "Docs home" })).toBeVisible({ timeout: 30_000 });
  await frame.getByRole("heading", { name: "Docs home" }).click();
  await pressMod(page, "]");
  await expect(frame.getByRole("heading", { name: "Guide page" })).toBeVisible({ timeout: 30_000 });
  expect(await docsTabs(page)).toEqual([docKey("guide.html")]);
});

test("the docs tab is an ordinary tab: it closes, and Docs again starts fresh at the README @p0", async ({
  page,
}) => {
  await open(page);
  await helpDocs(page);
  const frame = docsFrame(page);
  await frame.locator("#start").click({ timeout: 30_000 });
  await expect(frame.getByRole("heading", { name: "Guide page" })).toBeVisible({ timeout: 30_000 });

  expect(await closeTab(page, docKey("guide.html"))).toBe(true);
  await expect.poll(() => docsTabs(page)).toEqual([]);

  await page.locator('[data-testid="left-nav-docs"]:visible').click();
  await expect.poll(() => docsTabs(page)).toEqual([README]);
  await expect(docsFrame(page).getByRole("heading", { name: "Docs home" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(docsFrame(page).getByRole("button", { name: "Back" })).toBeDisabled();
});

test("the Docs row sits below the nav's list, and in a short nav gives way instead of covering a row @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const box = (selector: string) =>
    page.evaluate((selector) => {
      const element = [...document.querySelectorAll(selector)].find(
        (e) => e.getBoundingClientRect().width > 0,
      );
      const { top, bottom, height } = element!.getBoundingClientRect();
      return { top, bottom, height };
    }, selector);
  for (const view of ["Context", "Workspaces", "Agents"]) {
    await page.getByRole("radio", { name: view }).click();
    for (const height of [950, 420]) {
      await page.setViewportSize({ width: 1600, height });
      const docs = await box('[data-testid="left-nav-docs"]');
      const pane = await box(`[data-nav-pane="${view.toLowerCase()}"]`);
      // The footer starts where the list ends, or is clipped to nothing: it never overlaps the list.
      expect(docs.top, `${view} at ${height}px`).toBeGreaterThanOrEqual(pane.bottom - 1);
      // The list keeps room for its header and a row (4.5rem), however short the nav is.
      expect(pane.height, `${view} at ${height}px`).toBeGreaterThanOrEqual(72);
    }
  }
});
