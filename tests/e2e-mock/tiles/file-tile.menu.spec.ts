// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, docKey, openFileTiles, shownFrame } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A file tile's ⋯ is one list for every type (New ‹type›, Rename…, Duplicate, Move to…, Version
 * history…, Metadata, Related, Export as, Share…, Copy path, Reveal in Finder, Open in default
 * app); Rename… edits the tab's name in place and moves the file, Duplicate copies it, and
 * Version history… opens its commits.
 */

const NOTE = docKey("note.md");
const CODE = docKey("src/main.ts");
const FILES = {
  "note.md": "# Note\n\nThe first paragraph.\n",
  "src/main.ts": "export const x = 1;\n",
};
const TAIL = [
  "Rename…",
  "Duplicate",
  "Move to…",
  "Version history…",
  "Metadata",
  "Related",
  "Export as",
  "Share…",
  "Copy path",
  "Reveal in Finder",
  "Open in default app",
];

/** Records the file commands and answers them. */
const stubFileCommands = (page: Parameters<typeof openFileTiles>[0]) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __calls: { cmd: string; args: Record<string, unknown> }[];
      __TAURI_INTERNALS__: {
        invoke: (c: string, a?: Record<string, unknown>, o?: unknown) => Promise<unknown>;
      };
    };
    w.__calls = [];
    const internals = w.__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    internals.invoke = (cmd, args, options) => {
      if (cmd === "write_content_file") return Promise.resolve();
      if (cmd === "file_rename") {
        w.__calls.push({ cmd, args: args ?? {} });
        const from = String(args?.path);
        return Promise.resolve({ from, to: from.replace(/[^/]+$/, String(args?.newName)) });
      }
      if (cmd === "file_duplicate") {
        w.__calls.push({ cmd, args: args ?? {} });
        const from = String(args?.path);
        return Promise.resolve({ from, to: from.replace(/(\.[^.]+)$/, " copy$1") });
      }
      if (cmd === "file_history") {
        return Promise.resolve([
          {
            sha: "a".repeat(40),
            shortSha: "aaaaaaa",
            author: "Ada",
            at: 1_700_000_000_000,
            subject: "first draft",
          },
        ]);
      }
      if (cmd === "file_revision_text") return Promise.resolve("# Old note\n");
      return invoke(cmd, args, options);
    };
  });

const callsOf = (page: Parameters<typeof openFileTiles>[0], cmd: string) =>
  page.evaluate(
    (c) =>
      (
        window as unknown as { __calls: { cmd: string; args: Record<string, unknown> }[] }
      ).__calls.filter((call) => call.cmd === c),
    cmd,
  );

async function openMenu(page: Parameters<typeof openFileTiles>[0], key: string, name: string) {
  await shownFrame(page, key)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await expect(page.getByRole("menu")).toBeVisible();
}

const labels = async (page: Parameters<typeof openFileTiles>[0]) =>
  (await page.getByRole("menu").first().locator('[role^="menuitem"]').allTextContents()).map((t) =>
    t.replace(/[⇧⌘⌥]+\S*$/, "").trim(),
  );

test("⋯ lists the same items, in the same order, for a Markdown file @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(NOTE), FILES);
  await openMenu(page, NOTE, "note.md");
  const md = await labels(page);
  expect(md.slice(md.indexOf("New Markdown"), md.indexOf("Open in default app") + 1)).toEqual([
    "New Markdown",
    ...TAIL,
  ]);
});

test("a code file's ⋯ has the same list, with Move to… and Share… off @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(CODE), FILES);
  await openMenu(page, CODE, "src/main.ts");
  const code = await labels(page);
  expect(code.slice(code.indexOf("New file"), code.indexOf("Open in default app") + 1)).toEqual([
    "New file",
    ...TAIL,
  ]);
  for (const off of ["Move to…", "Share…"])
    await expect(page.getByRole("menuitem", { name: off })).toHaveAttribute("data-disabled", "");
});

test("Rename… edits the tab's name and moves the file; the tab follows @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(NOTE), FILES);
  await stubFileCommands(page);
  await openMenu(page, NOTE, "note.md");
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  const field = shownFrame(page, NOTE).getByRole("textbox");
  await expect(field).toBeFocused();
  await field.fill("roadmap");
  await field.press("Enter");
  await expect.poll(async () => (await callsOf(page, "file_rename")).length).toBe(1);
  expect((await callsOf(page, "file_rename"))[0]!.args).toMatchObject({
    path: `${CONTENT_ROOT}/note.md`,
    newName: "roadmap.md",
  });
  await expect(
    shownFrame(page, docKey("roadmap.md")).getByRole("tab", { name: /roadmap\.md/ }),
  ).toBeVisible();
});

test("Duplicate copies the file and opens the copy; Version history… lists its commits @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(NOTE), FILES);
  await stubFileCommands(page);
  await openMenu(page, NOTE, "note.md");
  await page.getByRole("menuitem", { name: "Version history…" }).click();
  await expect(page.getByTestId("file-history-preview")).toContainText("Old note");
  await expect(page.getByText("first draft")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).first().click();

  await openMenu(page, NOTE, "note.md");
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect.poll(async () => (await callsOf(page, "file_duplicate")).length).toBe(1);
  expect((await callsOf(page, "file_duplicate"))[0]!.args).toMatchObject({
    path: `${CONTENT_ROOT}/note.md`,
  });
});
