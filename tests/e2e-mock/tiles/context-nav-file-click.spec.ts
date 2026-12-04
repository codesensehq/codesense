// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import {
  CONTENT_ROOT,
  STORES,
  TEAM_KEY,
  cellTabs,
  docKey,
  docPath,
  longMarkdown,
  serveFiles,
  tabsOfCell,
} from "./fixtures/file-tiles";

test.beforeEach(({ page }) => skipForemanLanding(page));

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

async function openApp(page: Page, tiles: boolean) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await listFiles(page);
  await page.goto(tiles ? "/?tiles=on" : "/");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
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
