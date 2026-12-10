// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docKey, serveFiles } from "./fixtures/file-tiles";

/**
 * A code file in a workspace's tile (a dashboard's app.js) draws only while its tab is the shown
 * one. Its editor sets its own visibility once loaded, which must follow the tile body's: a body
 * hidden behind another tab or left mounted after its tab closed must not draw over the tab shown.
 */

const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const BOARD = `${CONTENT_ROOT}/dashboards/demo-board`;
const SCRIPT = `${BOARD}/app.js`;
const SCRIPT_KEY = docKey("dashboards/demo-board/app.js");

async function installWorld(page: Page) {
  await skipForemanLanding(page);
  await navOnContext(page);
  await page.addInitScript(
    ([root, board]) => {
      localStorage.setItem("mock.tilesBottomSlot", "on");
      localStorage.setItem("mock.tilesMainWorkspace", "on");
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
        absoluteDirPath: root,
        subEpics: [node("dashboards", root, [node("demo-board", `${root}/dashboards`)])],
      };
      const entry = (path: string, over = {}) => ({
        name: path.split("/").pop(),
        path,
        is_dir: false,
        extension: path.split(".").pop(),
        size: 10,
        ...over,
      });
      const dir = { is_dir: true, extension: null, size: null };
      const listings: Record<string, unknown[]> = {
        [root]: [entry(`${root}/dashboards`, dir)],
        [`${root}/dashboards`]: [entry(board, { ...dir, has_manifest: true })],
        [board]: [
          entry(`${board}/dashboard.yml`),
          entry(`${board}/index.html`),
          entry(`${board}/app.js`),
        ],
      };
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
            return original(command, args);
          };
        },
      });
    },
    [CONTENT_ROOT, BOARD] as const,
  );
}

/** Opens the app with a workspace in main and app.js pinned as a tab beside its terminal. */
async function openScriptTab(page: Page) {
  await installWorld(page);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on&persist=session");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await serveFiles(page, { "dashboards/demo-board/app.js": "const stale_marker = 1;\n" });
  await page.evaluate(
    async ([app, teamKey]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      await newNamedWorkspace(teamKey, { name: "Sprint" });
    },
    [APP, TEAM_KEY] as const,
  );
  await page.getByRole("button", { name: "dashboards", exact: true }).click();
  await page
    .locator(`[data-filepath="${BOARD}"]`)
    .getByRole("button", { name: "demo-board" })
    .click({ modifiers: ["Alt"] });
  // A double-click pins the file into the workspace's tile.
  await page
    .locator(`[data-filepath="${SCRIPT}"]`)
    .getByRole("button", { name: "app.js", exact: true })
    .dblclick();
}

/** The script's editor in main's tiles (not the file area's copy). */
const tileEditor = (page: Page) =>
  page.locator(`[data-tile-body-layer] [data-tile-body="${SCRIPT_KEY}"] .cm-editor`);
const terminalTab = (page: Page) => page.getByRole("tab", { name: /Terminal 1/ }).first();

test("a code file's editor stops drawing when another tab of its tile is shown @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openScriptTab(page);
  await expect(tileEditor(page)).toBeVisible({ timeout: 30_000 });

  await terminalTab(page).click();
  await expect(tileEditor(page)).toBeHidden();
});

test("a code file's editor does not draw over the terminal once its tab closes @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openScriptTab(page);
  await expect(tileEditor(page)).toBeVisible({ timeout: 30_000 });

  const pill = page.locator(`[data-tile-tab="${SCRIPT_KEY}"]:visible`).last();
  await pill.hover();
  await pill.locator("[data-tile-tab-close]").click();
  await terminalTab(page).click();
  await expect(tileEditor(page)).toBeHidden();
});
