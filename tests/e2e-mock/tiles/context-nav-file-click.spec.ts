// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import {
  CONTENT_ROOT,
  STORES,
  TEAM_KEY,
  cellTabs,
  docKey,
  docPath,
  longMarkdown,
  serveFiles,
  serveHtmlFrames,
  tabsOfCell,
} from "./fixtures/file-tiles";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await navOnContext(page);
});

/**
 * A click on a file row in the Context nav. With tiles on, it opens the file as a preview tab in
 * the current workspace's tile and a double-click pins it; with tiles off, the same click opens a
 * viewer tab and no tile.
 */

const GUIDE = docKey("guide.md");
const FILES = { "guide.md": longMarkdown("Guide", "lanterns", 10) };
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const PREVIEW = "/src/features/viewer/lib/tile-preview.ts";

/** The nav lists `FILES` at the team's content root: the mock's scan lists nothing. */
async function listFiles(page: Page) {
  await page.addInitScript(
    ([root, names]) => {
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
            if (command !== "scan_pipeline_tree" || args.teamContentPath !== root)
              return original(command, args);
            return Promise.resolve({
              dirPath: "",
              dirName: "",
              absoluteDirPath: root,
              stories: [],
              docs: names.map((fileName) => ({ fileName, filePath: `${root}/${fileName}` })),
              subEpics: [],
              orderError: null,
              mainDoc: null,
            });
          };
        },
      });
    },
    [CONTENT_ROOT, Object.keys(FILES)] as const,
  );
}

/** With tiles on, the workspace's tiles are in the terminal section, which starts hidden: show it,
 *  so a file opened in a workspace's tile is on screen. */
const showTiles = (page: Page) =>
  page.evaluate(() => window.__stores!.useViewerStore.getState().setTerminalVisible(true));

async function openApp(page: Page, tiles: boolean) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await listFiles(page);
  await page.goto(tiles ? "/?tiles=on" : "/");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  if (tiles) await showTiles(page);
  await serveFiles(page, FILES);
}

const navRow = (page: Page) =>
  page
    .locator(`[data-filepath="${docPath("guide.md")}"]`)
    .getByRole("button", { name: "guide", exact: true });

/** The tile keys shown as previews, with the cell each is in. */
const previews = (page: Page) =>
  page.evaluate(async (preview) => {
    const { tilePreviews } = await import(/* @vite-ignore */ preview);
    return Object.fromEntries(tilePreviews() as Map<string, string>);
  }, PREVIEW);

test("tiles on: a click on a Context file row previews it in the workspace's tile; a double-click pins it @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openApp(page, true);
  const id = await page.evaluate(async (app) => {
    const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
    return (await newNamedWorkspace("codesense/docs:getting-started", { name: "Sprint" })) as
      | string
      | null;
  }, APP);
  expect(id).toBe("ws:sprint");

  await navRow(page).click();
  await expect.poll(() => tabsOfCell(page, id!)).toEqual({ keys: [id, GUIDE], active: GUIDE });
  await expect.poll(() => previews(page)).toEqual({ [GUIDE]: id });
  await expect(page.getByText("Paragraph 1 about lanterns.")).toBeVisible({ timeout: 30_000 });

  await navRow(page).dblclick();
  await expect.poll(() => previews(page)).toEqual({});
  expect(await tabsOfCell(page, id!)).toEqual({ keys: [id, GUIDE], active: GUIDE });
});

test("tiles off: a click on a Context file row opens a viewer tab and no tile @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openApp(page, false);

  await navRow(page).click();
  await expect
    .poll(() =>
      page.evaluate(
        ([store, teamKey]) =>
          import(/* @vite-ignore */ store).then(({ useViewerStore }) =>
            (
              (useViewerStore.getState().openTabs[teamKey] ?? []) as {
                path: string;
                preview?: boolean;
              }[]
            ).map((t) => ({ path: t.path, preview: !!t.preview })),
          ),
        [STORES.viewer, TEAM_KEY] as const,
      ),
    )
    .toContainEqual({ path: docPath("guide.md"), preview: true });
  await expect(page.getByText("Paragraph 1 about lanterns.")).toBeVisible({ timeout: 30_000 });
  expect(Object.values(await cellTabs(page)).flat()).not.toContain(GUIDE);
});

// -- A folder with a manifest is one dashboard file in the list ------------------------------

const BOARD = `${CONTENT_ROOT}/demo-board`;
const PLAIN = `${CONTENT_ROOT}/plain-site`;
const DASHBOARDS = `${CONTENT_ROOT}/dashboards`;
const NESTED_BOARD = `${DASHBOARDS}/nested-board`;
const entry = (path: string, over: Record<string, unknown> = {}) => ({
  name: path.split("/").pop(),
  path,
  is_dir: false,
  extension: path.includes(".") ? path.split(".").pop() : null,
  size: 10,
  ...over,
});
const dir = (path: string, over: Record<string, unknown> = {}) =>
  entry(path, { is_dir: true, extension: null, size: null, ...over });

/** The team's content root lists a dashboard folder, a plain site folder and a file. */
async function listDashboardFolders(
  page: Page,
  nested = false,
  manifests: Record<string, string> = {},
) {
  const node = (name: string, parent: string, subEpics: unknown[] = []) => ({
    dirPath: name,
    dirName: name,
    absoluteDirPath: `${parent}/${name}`,
    stories: [],
    docs: [],
    subEpics,
    orderError: null,
    mainDoc: null,
  });
  const scanned = {
    ...node("", ""),
    dirName: "",
    absoluteDirPath: CONTENT_ROOT,
    subEpics: nested
      ? [
          node("dashboards", CONTENT_ROOT, [
            node("nested-board", DASHBOARDS),
            node("notes", DASHBOARDS),
          ]),
        ]
      : [],
  };
  const listings = {
    ...(nested
      ? {
          [DASHBOARDS]: [dir(NESTED_BOARD, { has_manifest: true }), dir(`${DASHBOARDS}/notes`)],
          [NESTED_BOARD]: [
            entry(`${NESTED_BOARD}/dashboard.yml`),
            entry(`${NESTED_BOARD}/index.html`),
          ],
        }
      : {}),
    [CONTENT_ROOT]: [
      ...(nested ? [dir(DASHBOARDS)] : []),
      dir(BOARD, { has_manifest: true }),
      dir(PLAIN),
      entry(`${CONTENT_ROOT}/settings.json`),
    ],
    [BOARD]: [entry(`${BOARD}/dashboard.yml`), entry(`${BOARD}/index.html`)],
    [PLAIN]: [entry(`${PLAIN}/index.html`)],
  };
  await page.addInitScript(
    ([root, listings, scanned, manifests]) => {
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
            if (command === "list_directory" && String(args.dirPath) in listings)
              return Promise.resolve(listings[String(args.dirPath)]);
            if (command === "scan_pipeline_tree" && args.teamContentPath === root)
              return Promise.resolve(scanned);
            if (command === "read_file" && String(args.path) in manifests)
              return Promise.resolve(manifests[String(args.path)]);
            return original(command, args);
          };
        },
      });
    },
    [CONTENT_ROOT, listings, scanned, manifests] as const,
  );
}

const rowOf = (page: Page, path: string) => page.locator(`[data-filepath="${path}"]`);
const BOARD_KEY = docKey("demo-board/index.html");

test("a folder with a manifest is one dashboard file: it opens its page, and expands to its files @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await serveHtmlFrames(page, "<h1>Demo board</h1>");
  await listDashboardFolders(page);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await showTiles(page);

  // One file row with the dashboard icon and no chevron, among the files; the plain folder stays one.
  const board = rowOf(page, BOARD);
  await expect(board).toBeVisible({ timeout: 30_000 });
  await expect(board.locator('[data-file-kind="dashboard"]')).toHaveCount(1);
  await expect(board.locator("[aria-expanded]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "plain-site", exact: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );

  // A click opens its entry page as one HTML tab.
  await board.getByRole("button", { name: "demo-board" }).click();
  await expect.poll(async () => Object.values(await cellTabs(page)).flat()).toContain(BOARD_KEY);
  await expect(
    page.frameLocator('[data-tile-shown="true"] iframe[src*="index.html"]').getByText("Demo board"),
  ).toBeVisible({ timeout: 30_000 });
  expect(
    Object.values(await cellTabs(page))
      .flat()
      .filter((k) => k === BOARD_KEY),
  ).toHaveLength(1);

  // ⌥-click lists its files without opening another tab; the menu then reads Hide Contents.
  await board.getByRole("button", { name: "demo-board" }).click({ modifiers: ["Alt"] });
  await expect(rowOf(page, `${BOARD}/dashboard.yml`)).toBeVisible();
  await board.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide Contents" }).click();
  await expect(rowOf(page, `${BOARD}/dashboard.yml`)).toHaveCount(0);

  // Show Contents lists them again, and the expanded state is kept for a restart.
  await board.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show Contents" }).click();
  await expect(rowOf(page, `${BOARD}/dashboard.yml`)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        ([store, teamKey]) =>
          import(/* @vite-ignore */ store).then(
            ({ useViewerStore }) =>
              useViewerStore.getState().statusNavExpandedPaths[teamKey] as string[],
          ),
        [STORES.viewer, TEAM_KEY] as const,
      ),
    )
    .toContain(BOARD);
});

test("a dashboard folder nested in a scanned folder is one dashboard file too @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await serveHtmlFrames(page, "<h1>Nested board</h1>");
  await listDashboardFolders(page, true);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await showTiles(page);

  await page.getByRole("button", { name: "dashboards", exact: true }).click();

  // The board is one file row with the dashboard icon and no chevron; its plain sibling stays a folder.
  const board = rowOf(page, NESTED_BOARD);
  await expect(board).toBeVisible({ timeout: 30_000 });
  await expect(board.locator('[data-file-kind="dashboard"]')).toHaveCount(1);
  await expect(board.locator("[aria-expanded]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "notes", exact: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );

  // A click opens its entry page.
  await board.getByRole("button", { name: "nested-board" }).click();
  await expect
    .poll(async () => Object.values(await cellTabs(page)).flat())
    .toContain(docKey("dashboards/nested-board/index.html"));
});

const tabOf = (page: Page, key: string) =>
  page.locator(`[data-tile-shown="true"] [data-tile-tab="${key}"] [role="tab"]`);

test("a dashboard's tab and its nav row read its manifest title, else the folder name @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await serveHtmlFrames(page, "<h1>Titled board</h1>");
  // `demo-board` has a title in its manifest; `nested-board`'s manifest has none.
  await listDashboardFolders(page, true, {
    [`${BOARD}/dashboard.yml`]: "title: Sales board\n",
    [`${NESTED_BOARD}/dashboard.yml`]: "entry: index.html\n",
  });
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await showTiles(page);

  // The nav row and the tab read the title, never the page's file name; the tab's hover title
  // still names the file.
  const board = rowOf(page, BOARD);
  await expect(board.getByRole("button", { name: "Sales board", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await board.getByRole("button", { name: "Sales board" }).click();
  await expect.poll(async () => Object.values(await cellTabs(page)).flat()).toContain(BOARD_KEY);
  await expect(tabOf(page, BOARD_KEY)).toContainText("Sales board");
  await expect(tabOf(page, BOARD_KEY)).not.toContainText("index.html");
  await expect(tabOf(page, BOARD_KEY)).toHaveAttribute("title", /index\.html/);

  // With no title the row and the tab read the folder name.
  await page.getByRole("button", { name: "dashboards", exact: true }).click();
  const nested = rowOf(page, NESTED_BOARD);
  await expect(nested.getByRole("button", { name: "nested-board", exact: true })).toBeVisible();
  await nested.getByRole("button", { name: "nested-board" }).click();
  const nestedKey = docKey("dashboards/nested-board/index.html");
  await expect.poll(async () => Object.values(await cellTabs(page)).flat()).toContain(nestedKey);
  await expect(tabOf(page, nestedKey)).toContainText("nested-board");
  await expect(tabOf(page, nestedKey)).not.toContainText("index.html");
});
