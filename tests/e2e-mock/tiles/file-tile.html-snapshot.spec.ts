// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, openFileTiles, serveHtmlFrames } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An HTML file's own action lives in its tab's ⋯: the page has no Snapshot row above it, and
 * ⋯ › Snapshot to context captures the page and toasts the same success as the row did.
 */

const PAGE = docKey("board.html");

test("an HTML file has no Snapshot row, and ⋯ › Snapshot to context saves it @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(
    page,
    leaf(PAGE),
    {},
    { before: () => serveHtmlFrames(page, `<h1>Board</h1>`, { fullShim: true }) },
  );
  const frame = page.frameLocator('[data-tile-body][data-tile-shown="true"] iframe[src*=".html"]');
  await expect(frame.getByRole("heading", { name: "Board" })).toBeVisible({ timeout: 30_000 });

  await expect(page.getByRole("button", { name: /snapshot/i })).toHaveCount(0);

  await page.getByRole("button", { name: /^More for/ }).click();
  const item = page.getByRole("menuitem", { name: "Snapshot to context" });
  await expect(item).toBeEnabled();
  await item.click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "Snapshot saved to context." }),
  ).toBeVisible({
    timeout: 30_000,
  });
});
