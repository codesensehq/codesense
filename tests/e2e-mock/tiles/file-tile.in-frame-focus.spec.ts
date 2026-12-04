// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import {
  docKey,
  focusedCell,
  longMarkdown,
  openFileTiles,
  pressMod,
  serveHtmlFrames,
  shownFrame,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A click anywhere in a file tile focuses it: inside an HTML file's frame the frame reports its
 * focus and the host focuses the tile holding it; on a Markdown file's text the tile's panels take
 * focus. ⌘F then docks find under the focused tile's bar, counting in its file alone.
 */

const GUIDE = docKey("guide.md");
const PAGE = docKey("page.html");
const FILES = { "guide.md": longMarkdown("Guide", "lanterns", 40) };
const PAGE_HTML = `<h1 id="page-title">Page title</h1><p>Some words to click on.</p>`;
const FIND = "Find in document...";

async function open(page: Page) {
  test.setTimeout(120_000);
  await openFileTiles(page, split("row", [leaf(GUIDE), leaf(PAGE)]), FILES, {
    before: () => serveHtmlFrames(page, PAGE_HTML),
  });
  await expect(shownFrame(page, GUIDE).getByText("Paragraph 3 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
}

const pageFrame = (page: Page) =>
  page.frameLocator(`[data-tile-body="${PAGE}"] [data-tile-frame="${PAGE}"] iframe`);

test("a click inside an HTML tile's frame focuses its tile, and ⌘F there docks find under its bar @p0", async ({
  page,
}) => {
  await open(page);
  await expect(pageFrame(page).locator("#page-title")).toBeVisible({ timeout: 30_000 });

  // The other tile is focused first.
  await shownFrame(page, GUIDE).getByRole("tab", { name: "guide.md" }).click();
  await expect.poll(() => focusedCell(page)).toBe(GUIDE);
  await expect(shownFrame(page, PAGE)).not.toHaveAttribute("data-tile-focused", "");

  await pageFrame(page).getByText("Some words to click on.").click();
  await expect.poll(() => focusedCell(page)).toBe(PAGE);
  await expect(shownFrame(page, PAGE)).toHaveAttribute("data-tile-focused", "");
  await expect(shownFrame(page, GUIDE)).not.toHaveAttribute("data-tile-focused", "");

  // Focus is still inside the frame: ⌘F reaches the host through the frame's bridge.
  await pressMod(page, "f");
  await expect(shownFrame(page, PAGE).getByPlaceholder(FIND)).toBeVisible();
  await expect(page.getByPlaceholder(FIND)).toHaveCount(1);
  await expect(shownFrame(page, GUIDE).getByPlaceholder(FIND)).toHaveCount(0);
});

test("a click on a Markdown tile's text focuses it, and ⌘F counts in that file alone @p0", async ({
  page,
}) => {
  await open(page);

  // The other tile is focused first.
  await shownFrame(page, PAGE)
    .getByRole("tab", { name: /^page\.html/ })
    .click();
  await expect.poll(() => focusedCell(page)).toBe(PAGE);

  await shownFrame(page, GUIDE).getByText("Paragraph 3 about lanterns.").click();
  await expect.poll(() => focusedCell(page)).toBe(GUIDE);
  await expect(shownFrame(page, GUIDE)).toHaveAttribute("data-tile-focused", "");

  await pressMod(page, "f");
  const find = shownFrame(page, GUIDE).getByPlaceholder(FIND);
  await expect(find).toBeVisible();
  await expect(page.getByPlaceholder(FIND)).toHaveCount(1);
  await find.fill("lanterns");
  await expect(shownFrame(page, GUIDE).getByText(/^\d+ of 40 in guide\.md$/)).toBeVisible();
});
