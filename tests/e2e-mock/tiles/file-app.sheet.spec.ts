// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import {
  bloatedXlsx,
  BUDGET,
  budgetXlsx,
  hostileXlsx,
  overGateBytes,
  REMOTE_DATA,
  REMOTE_LINK,
  tallXlsx,
} from "../../fixtures/file-apps/xlsx";
import { skipForemanLanding } from "./fixtures/app-layout";
import { serveBinaryFrames } from "./fixtures/binary-frames";
import { docKey, openFileTiles, shownFrame } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Excel files open as read-only sheet apps: a grid with row numbers and column letters, the
 * sheets as tabs (a select on a narrow tile), the selected cell's address and formula text in the
 * app bar, and the sheet's size in the status line. An agent's open can name a cell, a hostile
 * file draws as inert text and loads nothing, and the page look (Match theme or Classic) is
 * remembered.
 */

const SHEET = docKey("budget.xlsx");
const HOSTILE = docKey("hostile.xlsx");
const TALL = docKey("long.xlsx");
const BIG = docKey("huge.xlsx");
const BLOATED = docKey("bloated.xlsx");
const REMOTE_HOSTS = [
  new URL(REMOTE_LINK).hostname,
  new URL(REMOTE_DATA).hostname,
  "remote-image.invalid",
];
const TILE_FILES = {
  "budget.xlsx": "",
  "hostile.xlsx": "",
  "long.xlsx": "",
  "huge.xlsx": "",
  "bloated.xlsx": "",
};

/** Records what the page asks the system to open, in `window.__opened`. */
async function recordOpens(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as {
      __opened: string[];
      __TAURI_INTERNALS__: { invoke: (cmd: string, args?: { url?: string }) => Promise<unknown> };
    };
    w.__opened = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd.includes("opener") && args?.url) {
        w.__opened.push(args.url);
        return Promise.resolve(null);
      }
      return (invoke as (c: string, a?: unknown) => Promise<unknown>)(cmd, args);
    };
  });
}
const opened = (page: Page) =>
  page.evaluate(() => (window as unknown as { __opened?: string[] }).__opened ?? []);

async function open(page: Page, key: string, files: Parameters<typeof serveBinaryFrames>[1]) {
  const served = await serveBinaryFrames(page, files, REMOTE_HOSTS);
  await openFileTiles(page, leaf(key), TILE_FILES);
  await recordOpens(page);
  return served;
}

const frameOf = (page: Page, key: string) => shownFrame(page, key);
const cell = (page: Page, key: string, address: string) =>
  frameOf(page, key).locator(`[data-address="${address}"]`);

async function showAt(page: Page, key: string, at: string) {
  await page.evaluate(
    async ([tileKey, where]) => {
      const { handleFileRequest } = await import(
        /* @vite-ignore */ "/src/features/viewer/lib/file-ops.ts"
      );
      await handleFileRequest("file.show", { tileKey, at: where });
    },
    [key, at] as const,
  );
}

test("an Excel file opens as a grid with headers, sheet tabs and a Read only chip @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const frame = frameOf(page, SHEET);
  await expect(frame.getByTestId("sheet-viewer")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByTestId("file-save-state")).toHaveText("Read only");
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.header);
  await expect(cell(page, SHEET, "D2")).toHaveText(BUDGET.formula.shown);
  await expect(cell(page, SHEET, "B2")).toHaveText("12.50");
  await expect(frame.getByTestId("sheet-tab")).toHaveText([...BUDGET.sheets]);
  await expect(frame.getByTestId("sheet-tab").first()).toHaveAttribute("aria-selected", "true");
  await expect(frame.getByTestId("sheet-status")).toHaveText("8 rows × 4 columns");
  // Row numbers and column letters.
  await expect(
    frame.getByTestId("sheet-grid").getByText("C", { exact: true }).first(),
  ).toBeVisible();
  await expect(frame.getByTestId("sheet-grid")).toHaveAttribute("data-frozen-rows", "1");
  // The merge draws one wide cell.
  const merged = (await cell(page, SHEET, "A6").boundingBox())!;
  const single = (await cell(page, SHEET, "A7").boundingBox())!;
  expect(merged.width).toBeGreaterThan(single.width * 2);
  await expect(cell(page, SHEET, "B6")).toHaveCount(0);
});

test("the sheet tabs switch sheets @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const frame = frameOf(page, SHEET);
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.header, { timeout: 30_000 });
  await frame.getByTestId("sheet-tab").filter({ hasText: "Sheet2" }).click();
  await expect(frame.getByTestId("sheet-tab").filter({ hasText: "Sheet2" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(cell(page, SHEET, "A1")).toHaveText("Region");
  await expect(frame.getByTestId("sheet-name")).toHaveText("Sheet2");
  await frame.getByTestId("sheet-tab").filter({ hasText: "Notes" }).click();
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.note);
});

test("selecting a cell shows its address and formula text, never its result @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const frame = frameOf(page, SHEET);
  await expect(cell(page, SHEET, "D2")).toHaveText("30", { timeout: 30_000 });
  await cell(page, SHEET, "D2").click();
  await expect(frame.getByTestId("sheet-cell-ref")).toHaveText("D2");
  await expect(frame.getByTestId("sheet-formula")).toHaveText(`=${BUDGET.formula.text}`);
  await expect(cell(page, SHEET, "D2")).toHaveAttribute("data-selected", "");
  // A cell with no formula shows its own text.
  await cell(page, SHEET, "A2").click();
  await expect(frame.getByTestId("sheet-cell-ref")).toHaveText("A2");
  await expect(frame.getByTestId("sheet-formula")).toHaveText("Licences");
  // The arrow keys move the selection.
  await page.keyboard.press("ArrowRight");
  await expect(frame.getByTestId("sheet-cell-ref")).toHaveText("B2");
  // A web link follows a modified click only, through the system's app.
  await cell(page, SHEET, "A8").click();
  expect(await opened(page)).toEqual([]);
  await cell(page, SHEET, "A8").click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(() => opened(page)).toEqual(["https://example.com/budget"]);
});

test("tile_open at Sheet2!C5 opens Sheet2 with C5 selected and in view @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const frame = frameOf(page, SHEET);
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.header, { timeout: 30_000 });
  await showAt(page, SHEET, BUDGET.target.sheet + "!" + BUDGET.target.address);
  await expect(frame.getByTestId("sheet-tab").filter({ hasText: "Sheet2" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.getByTestId("sheet-cell-ref")).toHaveText("C5");
  const target = cell(page, SHEET, "C5");
  await expect(target).toHaveText(BUDGET.target.text);
  await expect(target).toHaveAttribute("data-selected", "");
  await expect(target).toBeInViewport();
});

test("tile_open at a sheet or cell the file lacks shows the first sheet with a plain note @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const frame = frameOf(page, SHEET);
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.header, { timeout: 30_000 });
  await frame.getByTestId("sheet-tab").filter({ hasText: "Notes" }).click();
  await showAt(page, SHEET, "Nope!A1");
  await expect(frame.getByTestId("sheet-tab").filter({ hasText: "Budget" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.getByTestId("sheet-status")).toHaveText(
    "There is no sheet “Nope” in this file. Showing Budget.",
  );
  await showAt(page, SHEET, "Sheet2!C99");
  await expect(frame.getByTestId("sheet-tab").filter({ hasText: "Sheet2" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.getByTestId("sheet-status")).toContainText("C99");
  await expect(frame.getByTestId("sheet-viewer")).toBeVisible();
});

test("a narrow tile swaps the sheet tabs for a select, a wide one keeps the tabs @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const frame = frameOf(page, SHEET);
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.header, { timeout: 30_000 });
  await expect(frame.getByTestId("sheet-tab").first()).toBeVisible();
  await expect(frame.getByTestId("sheet-select")).toBeHidden();
  await expect(frame.getByTestId("sheet-name")).toBeVisible();

  // Squeeze the tile to 380 px; the strip's own width decides, not the window's.
  await frame.getByTestId("sheet-status-line").evaluate((el) => (el.style.width = "380px"));
  const select = frame.getByTestId("sheet-select");
  await expect(select).toBeVisible();
  await expect(frame.getByTestId("sheet-tab").first()).toBeHidden();
  await select.selectOption({ label: "Sheet2" });
  await expect(cell(page, SHEET, "A1")).toHaveText("Region");
  // The grid scrolls inside the tile, not the page.
  const grid = frame.getByTestId("sheet-grid");
  const box = (await grid.boundingBox())!;
  expect(box.width).toBeGreaterThan(0);
});

test("the frozen header row stays at the top while the sheet scrolls @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, TALL, { "long.xlsx": tallXlsx(400) });
  const frame = frameOf(page, TALL);
  const grid = frame.getByTestId("sheet-grid");
  await expect(cell(page, TALL, "A1")).toHaveText("Header", { timeout: 30_000 });
  const before = (await cell(page, TALL, "A1").boundingBox())!;
  await grid.evaluate((el) => el.scrollTo({ top: 3000 }));
  await expect(cell(page, TALL, "A150")).toBeVisible();
  const after = (await cell(page, TALL, "A1").boundingBox())!;
  expect(Math.round(after.y)).toBe(Math.round(before.y));
  // Only the part in view is drawn.
  expect(await frame.getByRole("gridcell").count()).toBeLessThan(400);
});

test("a hostile workbook draws as inert text: no script, no request to a remote host @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { refused } = await open(page, HOSTILE, { "hostile.xlsx": hostileXlsx() });
  const frame = frameOf(page, HOSTILE);
  await expect(cell(page, HOSTILE, "A1")).toHaveText("click me", { timeout: 30_000 });
  await expect(cell(page, HOSTILE, "A2")).toHaveText("<script>window.__pwned = 2</script>");
  expect(await frame.getByTestId("sheet-grid").locator("script, img, a, [onerror]").count()).toBe(
    0,
  );
  // The formula is text in the app bar, not a link.
  await cell(page, HOSTILE, "A1").click();
  await expect(frame.getByTestId("sheet-formula")).toContainText('=HYPERLINK("javascript:');
  // A script link and a file link open nothing; a web and a mail link do, from a modified click.
  for (const address of ["A1", "A4", "A5"])
    await cell(page, HOSTILE, address).click({ modifiers: ["ControlOrMeta"] });
  expect(await opened(page)).toEqual([]);
  await cell(page, HOSTILE, "A6").click({ modifiers: ["ControlOrMeta"] });
  await cell(page, HOSTILE, "A7").click({ modifiers: ["ControlOrMeta"] });
  await expect
    .poll(() => opened(page))
    .toEqual(["https://example.com/ok", "mailto:someone@example.com"]);
  // A used range that claims the whole grid is cut to the gate, and says so.
  await expect(frame.getByTestId("sheet-status")).toHaveText(
    "Showing 5,000 of 1,048,576 rows · 200 of 16,384 columns",
  );
  expect(await page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned)).toBe(
    undefined,
  );
  expect(refused).toEqual([]);
});

test("a workbook over the size gate offers Open in default app @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, BIG, { "huge.xlsx": overGateBytes() });
  const gate = frameOf(page, BIG).getByTestId("sheet-over-gate");
  await expect(gate).toBeVisible({ timeout: 60_000 });
  await expect(gate.getByRole("button", { name: "Open in default app" })).toBeVisible();
  await expect(frameOf(page, BIG).getByTestId("sheet-grid")).toHaveCount(0);
});

test("a workbook that unpacks past the worker's limits shows the too-large note @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, BLOATED, { "bloated.xlsx": bloatedXlsx(17 * 1024 * 1024) });
  const tooLarge = frameOf(page, BLOATED).getByTestId("sheet-too-large");
  await expect(tooLarge).toContainText("This sheet is too large to show here", { timeout: 60_000 });
  await expect(tooLarge.getByRole("button", { name: "Open in default app" })).toBeVisible();
  await expect(frameOf(page, BLOATED).getByTestId("sheet-grid")).toHaveCount(0);
});

async function chooseLook(page: Page, key: string, name: string, look: string) {
  await frameOf(page, key)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  await page.getByRole("menuitemradio", { name: look }).click();
}

test("Page ▸ Classic gives a white grid, survives a reload, and leaves other types alone @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await open(page, SHEET, { "budget.xlsx": budgetXlsx() });
  const viewer = frameOf(page, SHEET).getByTestId("sheet-viewer");
  await expect(cell(page, SHEET, "A1")).toHaveText(BUDGET.header, { timeout: 30_000 });
  await expect(viewer).toHaveAttribute("data-page-look", "match");
  const matchBackground = await cell(page, SHEET, "A1").evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  expect(matchBackground).not.toBe("rgb(255, 255, 255)");

  await chooseLook(page, SHEET, "budget.xlsx", "Classic");
  await expect(viewer).toHaveAttribute("data-page-look", "classic");
  await expect(cell(page, SHEET, "A1")).toHaveCSS("background-color", "rgb(255, 255, 255)");

  await page.reload();
  await openFileTiles(page, leaf(SHEET), TILE_FILES);
  await expect(frameOf(page, SHEET).getByTestId("sheet-viewer")).toHaveAttribute(
    "data-page-look",
    "classic",
    { timeout: 30_000 },
  );
  const stored = await page.evaluate(() => localStorage.getItem("codesense:file-page-look"));
  expect(JSON.parse(stored!)).toEqual({ sheet: "classic" });
});
