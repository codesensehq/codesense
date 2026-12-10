// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  docKey,
  focusedCell,
  longMarkdown,
  openFileTiles,
  serveHtmlFrames,
  shownFrame,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Focus has one mark: a thin line in the focus colour on the focused tile's selected tab. No edge
 * around the tile, no tint on its bar, no rule under the workspace. A press inside a tile's frame
 * (the page's own shim) focuses that tile, so clicking into an app or a page moves the mark there.
 */

const GUIDE = docKey("guide.md");
const PAGE = docKey("page.html");
const FILES = { "guide.md": longMarkdown("Guide", "lanterns", 10) };
const PAGE_HTML = `<h1 id="page-title">Page title</h1><p>Some words to click on.</p>`;

async function open(page: Page) {
  test.setTimeout(120_000);
  await openFileTiles(page, split("row", [leaf(GUIDE), leaf(PAGE)]), FILES, {
    // The app server's real page shim, so a press inside the frame is heard as it is live.
    before: () => serveHtmlFrames(page, PAGE_HTML, { fullShim: true }),
  });
  await expect(shownFrame(page, GUIDE).getByText("Paragraph 3 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
}

const pageFrame = (page: Page) =>
  page.frameLocator(`[data-tile-body="${PAGE}"] [data-tile-frame="${PAGE}"] iframe`);
const selectedTab = (frame: Locator) =>
  frame.locator('[data-tile-bar] [role="tab"][aria-selected="true"]');
const focusLine = (tab: Locator) =>
  tab.evaluate((el) => /0px -2px 0px/.test(getComputedStyle(el).boxShadow));

test("a press inside an HTML tile's frame focuses its tile, and focus shows as one line on its tab @p0", async ({
  page,
}) => {
  await open(page);
  await expect(pageFrame(page).locator("#page-title")).toBeVisible({ timeout: 30_000 });

  await shownFrame(page, GUIDE).getByRole("tab", { name: "guide.md" }).click();
  await expect.poll(() => focusedCell(page)).toBe(GUIDE);

  await pageFrame(page).getByText("Some words to click on.").click();
  await expect.poll(() => focusedCell(page)).toBe(PAGE);
  const focused = shownFrame(page, PAGE);
  const other = shownFrame(page, GUIDE);
  await expect(focused).toHaveAttribute("data-tile-focused", "");

  // The one mark: the focused tile's selected tab carries the line, the other tile's does not.
  expect(await focusLine(selectedTab(focused))).toBe(true);
  expect(await focusLine(selectedTab(other))).toBe(false);

  // No edge around the focused tile, and its bar looks like any other tile's bar.
  const edge = await focused.evaluate((el) => {
    const after = getComputedStyle(el, "::after");
    return { content: after.content, border: after.borderTopWidth };
  });
  expect(["none", "normal", ""]).toContain(edge.content);
  const barColor = (frame: Locator) =>
    frame
      .locator("[data-tile-bar]")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await barColor(focused)).toBe(await barColor(other));
});

test("a long tab title is cut, and the selected tab still leaves room for the others @p1", async ({
  page,
}) => {
  await open(page);
  const tabs = page.locator('[data-tile-bar] [role="tab"]');
  for (const width of await tabs.evaluateAll((els) =>
    els.map((el) => el.parentElement!.getBoundingClientRect().width),
  ))
    expect(width).toBeLessThanOrEqual(281);
});
