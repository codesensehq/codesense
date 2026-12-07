// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import {
  CONTENT_ROOT,
  STORES,
  TEAM_KEY,
  docKey,
  docPath,
  longMarkdown,
  shownFrame,
} from "./fixtures/file-tiles";

/**
 * One file shown twice, in the file area and in main's workspace: Edit source on one copy turns only that
 * copy to the editor, and the other keeps previewing, so one tab can read while the other edits.
 */

const FILES = { "guide.md": longMarkdown("Guide", "lanterns", 10) };
const GUIDE = docKey("guide.md");
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const URL = "/?tiles=on&persist=session";

/** Main's slot on, the nav listing `FILES` at the team's content root, and each served from the
 *  page from its first load on, so a restored tab reads its file as it mounts. */
async function installWorld(page: Page) {
  await skipForemanLanding(page);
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

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
}

/** Opens a named workspace on the team, the one main shows. */
const newWorkspace = (page: Page, name: string) =>
  page.evaluate(
    async ([app, teamKey, name]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      return (await newNamedWorkspace(teamKey, { name })) as string | null;
    },
    [APP, TEAM_KEY, name] as const,
  );

const navRow = (page: Page, name: string) =>
  page
    .locator(`[data-filepath="${docPath(`${name}.md`)}"]`)
    .getByRole("button", { name, exact: true });

const area = (page: Page) => page.getByTestId("file-area");
const areaEditor = (page: Page) => area(page).locator(".cm-content");
/** Turns a copy's source mode on from its ⋯ menu (the stopgap until the mode switch lands). */
const editIn = async (page: Page, scope: ReturnType<Page["locator"]>) => {
  await scope.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Edit source" }).click();
};

test.beforeEach(({ page }) => installWorld(page));

/** Opens `key` as a tile of its own in main's foreground; its cell. */
const openAsMainTile = (page: Page, key: string) =>
  page.evaluate(
    async ([keys, teamKey, key]) => {
      const { openKeyAsNewTile } = await import(/* @vite-ignore */ keys);
      return openKeyAsNewTile(teamKey, key) as string | null;
    },
    [STORES.keys, TEAM_KEY, key] as const,
  );

test("Edit source on one copy of a file edits only that copy, the file area's or main's @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  // The nav click opens guide.md in the file area; main then holds a copy as a tile of its own.
  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible();
  const cell = await openAsMainTile(page, GUIDE);
  expect(cell).not.toBeNull();
  const main = shownFrame(page, cell!);
  await expect(area(page).getByText("lanterns").first()).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText("lanterns").first()).toBeVisible({ timeout: 30_000 });

  // Edit in the area: it edits there, and main's copy still previews.
  await editIn(page, page.getByTestId("title-bar-file-tabs"));
  await expect(areaEditor(page)).toBeVisible();
  await expect(main.locator(".cm-content")).toHaveCount(0);
  await expect(main.getByText("lanterns").first()).toBeVisible();

  // Edit in main: it edits there too, while the area stays as it is.
  await editIn(page, main);
  await expect(main.locator(".cm-content")).toBeVisible();
  await expect(areaEditor(page)).toBeVisible();
});
