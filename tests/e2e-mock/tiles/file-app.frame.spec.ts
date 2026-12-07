// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, openFileTiles, shownFrame } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A file tile's frame: its save state sits in the tab bar's right cluster, and under 420 px the
 * cluster keeps the save state, ⋯ and ✕ while minimize folds into ⋯. A Markdown file saves itself:
 * no Edit, Save or Done, a Saved state after the edit lands.
 */

const NOTE = docKey("note.md");
const SIDE_A = docKey("side-a.md");
const SIDE_B = docKey("side-b.md");
const FILES = {
  "note.md": "# Note\n\nThe first paragraph.\n",
  "side-a.md": "# A\n",
  "side-b.md": "# B\n",
};

/** The editor's writes land, as they do in the app. */
const acceptWrites = (page: Parameters<typeof openFileTiles>[0]) =>
  page.evaluate(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown, o?: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    internals.invoke = (cmd, args, options) =>
      cmd === "write_content_file" ? Promise.resolve() : invoke(cmd, args, options);
  });

async function openNote(page: Parameters<typeof openFileTiles>[0], tree = leaf(NOTE)) {
  await openFileTiles(page, tree, FILES);
  await acceptWrites(page);
  await expect(shownFrame(page, NOTE).getByText("The first paragraph.")).toBeVisible({
    timeout: 30_000,
  });
}

const sourceMode = async (page: Parameters<typeof openFileTiles>[0]) => {
  await shownFrame(page, NOTE).getByRole("button", { name: "More for note.md" }).click();
  await page.getByRole("menuitem", { name: "Edit source" }).click();
  // The menu hands focus back to ⋯ as it closes; let the editor mount before typing into it.
  await expect(shownFrame(page, NOTE).locator(".cm-content")).toContainText("The first paragraph.");
  await expect(page.getByRole("menu")).toHaveCount(0);
};

test("an edited Markdown tile saves itself, with no Edit, Save or Done @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openNote(page);
  const frame = shownFrame(page, NOTE);
  await expect(frame.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await sourceMode(page);
  await frame.locator(".cm-content").click();
  await page.keyboard.type("Typed words");
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute(
    "data-state",
    /edited|saving|saved/,
  );
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 10_000,
  });
  for (const name of ["Save", "Done", "Done editing"])
    await expect(frame.getByRole("button", { name, exact: true })).toHaveCount(0);
});

test("under 420 px the bar keeps the save state, ⋯ and ✕, and minimize folds into ⋯ @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Three tiles side by side at 1500 px leave the note's tile about 400 px wide.
  await openNote(page, split("row", [leaf(NOTE), leaf(SIDE_A), leaf(SIDE_B)]));
  await page.setViewportSize({ width: 1500, height: 900 });
  await sourceMode(page);
  await shownFrame(page, NOTE).locator(".cm-content").click();
  await page.keyboard.type("x");
  const frame = shownFrame(page, NOTE);
  await expect.poll(async () => (await frame.boundingBox())?.width ?? 0).toBeLessThan(420);
  const cluster = frame.locator("[data-tile-controls]");
  await expect(cluster.getByTestId("file-save-state")).toBeVisible();
  await expect(cluster.getByRole("button", { name: "More for note.md" })).toBeVisible();
  await expect(
    cluster.getByRole("button", { name: /^(Close note\.md|Unsaved, close)$/ }),
  ).toBeVisible();
  await expect(cluster.getByRole("button", { name: "Minimize group" })).toHaveCount(0);
});
