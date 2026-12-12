// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * The file area's tabs in the window's top row: with the area open, its tabs are the "Open files"
 * tab list in the title bar's cell over the area, from its left edge, with the shown tab's ⋯ at
 * the cell's right end, and the area has no tab row of its own. The cell follows the area while
 * the divider moves and goes with it. In a narrow cell the pills fold into "+N ⌄", last first,
 * before any would clip; the shown one never folds and truncates down to 72 px, and ⋯ never
 * clips. "+N" lists what folded in tab order and shows the one picked. The cell's empty space
 * drags the window as the title bar does.
 */

const NAMES = ["guide", "notes", "plan", "roadmap", "retro", "changelog"];
const FILES = Object.fromEntries(
  NAMES.map((name) => [`${name}.md`, longMarkdown(name, "lanterns", 4)]),
);
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";

/** Main's slot on, the nav listing `FILES` at the team's content root, each served from the
 *  page from its first load on. */
async function installWorld(page: Page) {
  await skipForemanLanding(page);
  await navOnContext(page);
  await page.addInitScript(
    ([root, files]) => {
      localStorage.setItem("mock.tilesBottomSlot", "on");
      localStorage.setItem("mock.tilesMainWorkspace", "on");
      type Internals = {
        invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
      };
      let installed: Internals;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => installed,
        set: (internals: Internals) => {
          installed = internals;
          const original = internals.invoke.bind(internals);
          internals.invoke = (command, args = {}) => {
            if (command === "scan_pipeline_tree" && args.teamContentPath === root)
              return Promise.resolve({
                dirPath: "",
                dirName: "",
                absoluteDirPath: root,
                stories: [],
                docs: Object.keys(files).map((fileName) => ({
                  fileName,
                  filePath: `${root}/${fileName}`,
                })),
                subEpics: [],
                orderError: null,
                mainDoc: null,
              });
            const path = args.path;
            if (command === "read_file" && typeof path === "string") {
              const name = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
              if (name !== null && name in files) return Promise.resolve(files[name]);
            }
            return original(command, args);
          };
        },
      });
    },
    [CONTENT_ROOT, FILES] as const,
  );
}

async function openApp(page: Page, width = 1600) {
  await page.setViewportSize({ width, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  const opened = await page.evaluate(
    async ([app, teamKey]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      return (await newNamedWorkspace(teamKey, { name: "Sprint" })) as string | null;
    },
    [APP, TEAM_KEY] as const,
  );
  expect(opened).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
}

const navRow = (page: Page, name: string) =>
  page
    .locator(`[data-filepath="${docPath(`${name}.md`)}"]`)
    .getByRole("button", { name, exact: true });

const cell = (page: Page) => page.getByTestId("file-area-tabs");
const files = (page: Page) => cell(page).getByRole("tablist", { name: "Open files" });
const pill = (page: Page, name: string) => files(page).getByRole("tab", { name: `${name}.md` });
const fold = (page: Page) => cell(page).locator("[data-tile-tab-more]");
const more = (page: Page) => cell(page).getByRole("button", { name: /^More for / });
const area = (page: Page) => page.getByTestId("file-area");
const edge = (page: Page) => page.getByTestId("file-area-edge");

const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!;

/** Drags the divider between main and the area by `dx` px, in steps, as a person would. */
async function dragEdge(page: Page, dx: number) {
  const b = await box(edge(page));
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

/** The file area's tabs and shown tab, as the store keeps them. */
const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active };
  });

/** Opens each of `names` from the nav, in order. */
async function openFiles(page: Page, names: readonly string[]) {
  for (const name of names) await navRow(page, name).click();
  await expect
    .poll(async () => (await fileArea(page)).tabs)
    .toEqual(names.map((name) => docKey(`${name}.md`)));
}

/** The cell lies over the area: it starts at the area's left edge (within its border). */
async function expectOverArea(page: Page) {
  await expect
    .poll(async () => Math.abs((await box(cell(page))).x - (await box(area(page))).x))
    .toBeLessThan(2);
}

/** Records the window's drag calls from now on into `window.__dragIpc`. */
const watchDrags = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __dragIpc: string[];
    };
    w.__dragIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      if (cmd.includes("start_dragging")) w.__dragIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });
const drags = (page: Page) =>
  page.evaluate(() => (window as unknown as { __dragIpc: string[] }).__dragIpc.length);

test.beforeEach(({ page }) => installWorld(page));

test("the file area's tabs sit in the top row over the area, ⋯ at the cell's end, and the area has no tab row @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  // No area, no cell.
  await expect(cell(page)).toHaveCount(0);

  await openFiles(page, ["guide", "notes"]);
  await expect(files(page)).toBeVisible();
  await expect(files(page).getByRole("tab")).toHaveCount(2);
  await expect(pill(page, "notes")).toHaveAttribute("aria-selected", "true");
  // In the cell at the top of the area's own column, over the area, from its left edge; the area
  // draws no bar.
  const bar = await box(cell(page));
  const list = await box(files(page));
  expect(list.y).toBeGreaterThanOrEqual(bar.y);
  expect(list.y + list.height).toBeLessThanOrEqual(bar.y + bar.height);
  expect(bar.y + bar.height).toBeLessThanOrEqual((await box(area(page))).y + 1);
  await expectOverArea(page);
  await expect(area(page).locator("[data-tile-bar]")).toHaveCount(0);
  await expect(area(page).getByRole("tab")).toHaveCount(0);
  // ⋯ and the hide button after it end the cell.
  const cellBox = await box(cell(page));
  const moreBox = await box(more(page));
  const hideBox = await box(cell(page).getByRole("button", { name: "Hide file area" }));
  expect(hideBox.x).toBeGreaterThanOrEqual(moreBox.x + moreBox.width);
  expect(cellBox.x + cellBox.width - (hideBox.x + hideBox.width)).toBeLessThan(10);
  // Tabs, as main's viewer tabs: the shown one 32 px, joined to the file below, with no ring.
  expect((await box(pill(page, "notes"))).height).toBe(32);
  // No 1 px ring; the area holding focus gives it the one focus mark, a 2 px line below.
  expect(await pill(page, "notes").evaluate((el) => getComputedStyle(el).boxShadow)).not.toMatch(
    /0px 0px 0px 1px/,
  );

  // Select and close act on the area's tabs, as in any tile.
  await pill(page, "guide").click();
  await expect.poll(() => fileArea(page)).toMatchObject({ active: docKey("guide.md") });
  await pill(page, "guide").hover();
  await cell(page)
    .locator(`[data-tile-tab="${docKey("guide.md")}"] [data-tile-tab-close]`)
    .click();
  await expect
    .poll(() => fileArea(page))
    .toEqual({
      tabs: [docKey("notes.md")],
      active: docKey("notes.md"),
    });
  // The tab's menu opens from a right-click, and from ⋯.
  await pill(page, "notes").click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await more(page).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");

  // Closing the last tab closes the area, and its cell with it.
  await cell(page)
    .locator(`[data-tile-tab="${docKey("notes.md")}"] [data-tile-tab-close]`)
    .click();
  await expect(area(page)).toHaveCount(0);
  await expect(cell(page)).toHaveCount(0);
});

test("the cell follows the area while the divider is dragged and the window resizes @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  await openFiles(page, ["guide", "notes"]);
  await expectOverArea(page);
  const before = (await box(cell(page))).width;

  // The divider, dragged (the area is on the left): the area grows, and its cell with it.
  await dragEdge(page, 200);
  await expect.poll(async () => (await box(area(page))).width).toBeGreaterThan(before + 100);
  await expectOverArea(page);
  // And back the other way.
  await dragEdge(page, -300);
  await expect.poll(async () => (await box(area(page))).width).toBeLessThan(before - 50);
  await expectOverArea(page);

  // A narrower window moves both.
  await page.setViewportSize({ width: 1200, height: 950 });
  await expectOverArea(page);
});

test("a narrow cell folds its pills into +N ⌄ last first; the shown pill never folds and ⋯ never clips @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  await openFiles(page, NAMES);
  // The divider narrows the area until some files fold.
  await dragEdge(page, -250);
  await expectOverArea(page);
  await expect(fold(page)).toBeVisible();

  // "+N ⌄" after the last pill, outlined at rest; no pill clips and ⋯ is whole in the cell.
  await expect(fold(page)).toHaveText(/^\+\d+$/);
  await expect(fold(page).locator("svg")).toHaveCount(1);
  expect(await fold(page).evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
  const listBox = await box(files(page));
  for (const tab of await files(page).getByRole("tab").all()) {
    const b = await box(tab);
    expect(b.x + b.width).toBeLessThanOrEqual(listBox.x + listBox.width + 0.5);
  }
  const lastPill = await box(files(page).getByRole("tab").last());
  expect((await box(fold(page))).x).toBeGreaterThanOrEqual(lastPill.x + lastPill.width);
  const cellBox = await box(cell(page));
  const moreBox = await box(more(page));
  expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(cellBox.x + cellBox.width);
  expect(moreBox.width).toBeGreaterThanOrEqual(23);

  // The pills that show are the first ones, the shown last one among them: the rest folded last
  // first. The shown tab (changelog, the last opened) never folds.
  const shown = await files(page)
    .getByRole("tab")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
  expect(shown).toContain("changelog.md");
  const others = shown.filter((name) => name !== "changelog.md");
  expect(others).toEqual(NAMES.slice(0, others.length).map((name) => `${name}.md`));

  // "+N" lists what folded in tab order and shows the one picked.
  await fold(page).click();
  const rows = page.getByRole("menuitem");
  const folded = NAMES.filter((name) => !shown.includes(`${name}.md`)).map((n) => `${n}.md`);
  await expect(rows).toHaveText(folded);
  await rows.first().click();
  await expect.poll(async () => (await fileArea(page)).active).toBe(docKey(folded[0]));
  await expect(pill(page, folded[0].replace(/\.md$/, ""))).toHaveAttribute("aria-selected", "true");

  // Narrower still: only the shown pill and +N, the pill truncating no lower than 72 px.
  await dragEdge(page, -1000);
  await expectOverArea(page);
  await expect(files(page).getByRole("tab")).toHaveCount(1);
  expect((await box(files(page).getByRole("tab"))).width).toBeGreaterThanOrEqual(71.5);
  // Still whole in its list, its ✕ showing.
  const active = await box(files(page).getByRole("tab"));
  const narrowList = await box(files(page));
  expect(active.x + active.width).toBeLessThanOrEqual(narrowList.x + narrowList.width + 0.5);
  const close = await box(cell(page).locator("[data-tile-tab-close]"));
  expect(close.x + close.width).toBeLessThanOrEqual(narrowList.x + narrowList.width + 0.5);
  expect(
    await cell(page)
      .locator("[data-tile-tab-close]")
      .evaluate((el) => getComputedStyle(el).opacity),
  ).toBe("1");
  const narrowCell = await box(cell(page));
  const narrowMore = await box(more(page));
  expect(narrowMore.x + narrowMore.width).toBeLessThanOrEqual(narrowCell.x + narrowCell.width);
});

test("empty space in the file tabs' cell drags the window; a pill does not @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  await openFiles(page, ["guide"]);
  await watchDrags(page);
  const list = await box(files(page));
  const moreBox = await box(more(page));
  const y = list.y + list.height / 2;

  // Between the last pill and ⋯: the title bar's space.
  await page.mouse.dblclick((list.x + list.width + moreBox.x) / 2, y);
  const dragged = await drags(page);
  expect(dragged).toBeGreaterThan(0);

  // A pill takes the press for itself.
  await pill(page, "guide").click();
  expect(await drags(page)).toBe(dragged);
});
