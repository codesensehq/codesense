// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

import { caretToDocStart } from "./fixtures/editor-keys";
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
  await shownFrame(page, NOTE).getByRole("radio", { name: "Source" }).click();
  await expect(shownFrame(page, NOTE).locator(".cm-content")).toContainText("The first paragraph.");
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

test("under 420 px the bar keeps the save state, ⋯ and the group's –, □ and × @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Three tiles side by side at 1500 px leave the note's tile about 400 px wide.
  await openNote(page, split("row", [leaf(NOTE), leaf(SIDE_A), leaf(SIDE_B)]));
  await page.setViewportSize({ width: 1500, height: 900 });
  // The switch folds into ⋯ at this width: Source is a radio item there.
  await shownFrame(page, NOTE).getByRole("button", { name: "More for note.md" }).click();
  await page.getByRole("menuitemradio", { name: "Source" }).click();
  await expect(shownFrame(page, NOTE).locator(".cm-content")).toContainText("The first paragraph.");
  await shownFrame(page, NOTE).locator(".cm-content").click();
  await page.keyboard.type("x");
  const frame = shownFrame(page, NOTE);
  await expect.poll(async () => (await frame.boundingBox())?.width ?? 0).toBeLessThan(420);
  const cluster = frame.locator("[data-tile-controls]");
  await expect(cluster.getByTestId("file-save-state")).toBeVisible();
  await expect(cluster.getByRole("radio")).toHaveCount(0);
  await expect(cluster.getByRole("button", { name: "More for note.md" })).toBeVisible();
  // –, the box and × are the group header's, above the bar (SV-TW-331).
  const header = frame.locator("[data-tile-group-header]");
  await expect(header.getByRole("button", { name: "Close tile group" })).toBeVisible();
  await expect(header.getByRole("button", { name: "Minimize tile group" })).toBeVisible();
  await expect(header.getByRole("button", { name: "Maximize tile group" })).toBeVisible();
});

test("⇧⌘V switches Rendered and Source, and the Markdown bar shows only in Source @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openNote(page);
  const frame = shownFrame(page, NOTE);
  const bar = frame.getByTestId("markdown-app-bar");
  const radio = (name: string) => frame.getByRole("radio", { name });
  await expect(radio("Rendered")).toHaveAttribute("aria-checked", "true");
  await expect(bar).toHaveCount(0);

  await frame.getByRole("tab", { name: /note\.md/ }).click();
  await page.keyboard.press("Meta+Shift+V");
  await expect(radio("Source")).toHaveAttribute("aria-checked", "true");
  await expect(frame.locator(".cm-content")).toContainText("The first paragraph.");
  await expect(bar).toBeVisible();
  expect((await bar.boundingBox())?.height).toBe(28);
  await expect(bar.getByRole("button")).toHaveCount(7);

  await frame.locator(".cm-content").click();
  await caretToDocStart(page);
  await bar.getByRole("button", { name: "Heading" }).click();
  await expect(frame.locator(".cm-content")).toContainText("## # Note");

  await page.keyboard.press("Meta+Shift+V");
  await expect(radio("Rendered")).toHaveAttribute("aria-checked", "true");
  await expect(bar).toHaveCount(0);
  await expect(frame.getByRole("heading", { name: "Note", exact: true })).toBeVisible();
});
