// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { hostileDocx, overGateBytes, PAGE_TEXT, REMOTE_IMAGE } from "../../fixtures/file-apps/docx";
import { pdfWithPhoto } from "../../fixtures/file-apps/pdf";
import { skipForemanLanding } from "./fixtures/app-layout";
import { serveBinaryFrames } from "./fixtures/binary-frames";
import { docKey, openFileTiles, shownFrame } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * PDF and Word files open as read-only file apps: each in its own viewer inside the frame, with a
 * Read only chip. A PDF fits the tile's width and opens Classic; a Word file reflows, runs no
 * script and loads no remote picture; each type's Page ▸ look survives a reload; and a file over
 * its size gate offers Open in default app instead.
 */

const PDF = docKey("deck.pdf");
const DOC = docKey("plan.docx");
const BIG_DOC = docKey("huge.docx");
const BIG_PDF = docKey("huge.pdf");
const LEGACY = docKey("legacy.xls");
const REMOTE_HOST = new URL(REMOTE_IMAGE).hostname;
const TILE_FILES = {
  "deck.pdf": "",
  "plan.docx": "",
  "huge.docx": "",
  "huge.pdf": "",
  "legacy.xls": "",
};

async function open(page: Page, key: string, files: Parameters<typeof serveBinaryFrames>[1]) {
  const served = await serveBinaryFrames(page, files, [REMOTE_HOST]);
  await openFileTiles(page, leaf(key), TILE_FILES);
  return served;
}

const frameOf = (page: Page, key: string) => shownFrame(page, key);

test("a PDF opens in its viewer with a Read only chip, fitted to the tile's width @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, PDF, { "deck.pdf": pdfWithPhoto(12) });
  const viewer = frameOf(page, PDF).getByTestId("pdf-viewer");
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(viewer).toHaveAttribute("data-page-look", "classic");
  await expect(frameOf(page, PDF).getByTestId("file-save-state")).toHaveText("Read only");
  const pdfFrame = frameOf(page, PDF).getByTestId("pdf-frame");
  await expect(pdfFrame).toHaveAttribute("src", /#view=FitH$/);
  const [outer, inner] = await Promise.all([viewer.boundingBox(), pdfFrame.boundingBox()]);
  expect(Math.round(inner!.width)).toBe(Math.round(outer!.width));
});

test("a Word file shows its page, inert: no script runs, no remote picture loads @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { refused } = await open(page, DOC, { "plan.docx": hostileDocx() });
  const sheet = frameOf(page, DOC).getByTestId("doc-page");
  await expect(sheet.getByRole("heading", { name: PAGE_TEXT })).toBeVisible({ timeout: 30_000 });
  await expect(frameOf(page, DOC).getByTestId("file-save-state")).toHaveText("Read only");
  expect(await sheet.locator("script, img[src^='http'], [onerror], [onclick]").count()).toBe(0);
  expect(await sheet.locator('a[href^="javascript:" i]').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned)).toBe(
    undefined,
  );
  expect(refused).toEqual([]);
});

test("a Word file reflows on a narrow tile and keeps its page width on a wide one @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, DOC, { "plan.docx": hostileDocx() });
  const viewer = frameOf(page, DOC).getByTestId("doc-viewer");
  const sheet = frameOf(page, DOC).getByTestId("doc-page");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const wide = (await sheet.boundingBox())!.width;
  expect(wide).toBeLessThanOrEqual(816);
  await page.setViewportSize({ width: 560, height: 900 });
  await expect
    .poll(async () => {
      const [v, s] = await Promise.all([
        viewer.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth })),
        sheet.boundingBox(),
      ]);
      return v.scroll <= v.client && s!.width <= v.client && s!.width < wide;
    })
    .toBe(true);
});

test("a file over its size gate offers Open in default app instead @p0", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, BIG_DOC, { "huge.docx": overGateBytes() });
  const gate = frameOf(page, BIG_DOC).getByTestId("doc-over-gate");
  await expect(gate).toBeVisible({ timeout: 60_000 });
  await expect(gate.getByRole("button", { name: "Open in default app" })).toBeVisible();
  await expect(frameOf(page, BIG_DOC).getByTestId("doc-page")).toHaveCount(0);
});

test("a PDF over 100 MB and a legacy .xls file get a placeholder, not a viewer @p1", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page, BIG_PDF, { "huge.pdf": { claims: 100 * 1024 * 1024 + 1 } });
  const gate = frameOf(page, BIG_PDF).getByTestId("pdf-over-gate");
  await expect(gate).toBeVisible({ timeout: 120_000 });
  await expect(gate.getByRole("button", { name: "Open in default app" })).toBeVisible();

  await open(page, LEGACY, { "legacy.xls": Buffer.from("not read") });
  const sheet = frameOf(page, LEGACY).getByTestId("xls-placeholder");
  await expect(sheet).toContainText("Legacy .xls files open in your default app", {
    timeout: 30_000,
  });
  await expect(sheet.getByRole("button", { name: "Open in default app" })).toBeVisible();
});

async function chooseLook(page: Page, key: string, name: string, look: string) {
  await frameOf(page, key)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  await page.getByRole("menuitemradio", { name: look }).click();
}

test("Page ▸ Classic gives a white page on a light desk, survives a reload, and leaves other types @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await open(page, DOC, { "plan.docx": hostileDocx(), "deck.pdf": pdfWithPhoto(3) });
  const viewer = frameOf(page, DOC).getByTestId("doc-viewer");
  await expect(frameOf(page, DOC).getByTestId("doc-page")).toBeVisible({ timeout: 30_000 });
  await expect(viewer).toHaveAttribute("data-page-look", "match");
  const matchPage = await frameOf(page, DOC)
    .getByTestId("doc-page")
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(matchPage).not.toBe("rgb(255, 255, 255)");

  await chooseLook(page, DOC, "plan.docx", "Classic");
  await expect(viewer).toHaveAttribute("data-page-look", "classic");
  await expect(frameOf(page, DOC).getByTestId("doc-page")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  await expect(viewer).toHaveCSS("background-color", "rgb(228, 230, 234)");

  await page.reload();
  await openFileTiles(page, leaf(DOC), TILE_FILES);
  await expect(frameOf(page, DOC).getByTestId("doc-viewer")).toHaveAttribute(
    "data-page-look",
    "classic",
    { timeout: 30_000 },
  );
  const stored = await page.evaluate(() => localStorage.getItem("codesense:file-page-look"));
  expect(JSON.parse(stored!)).toEqual({ doc: "classic" });
});

test("tile_open at page=3 opens a PDF at its third page @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, PDF, { "deck.pdf": pdfWithPhoto(12) });
  const pdfFrame = frameOf(page, PDF).getByTestId("pdf-frame");
  await expect(pdfFrame).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async (key) => {
    const { handleFileRequest } = await import(
      /* @vite-ignore */ "/src/features/viewer/lib/file-ops.ts"
    );
    await handleFileRequest("file.show", { tileKey: key, at: "page=3" });
  }, PDF);
  await expect(frameOf(page, PDF).getByTestId("pdf-frame")).toHaveAttribute(
    "src",
    /#page=3&view=FitH$/,
  );
  await expect(frameOf(page, PDF).getByTestId("pdf-frame")).toHaveAttribute("data-page", "3");
});
