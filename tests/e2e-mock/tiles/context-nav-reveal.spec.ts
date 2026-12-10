// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import {
  CONTENT_ROOT,
  TEAM_KEY,
  docKey,
  docPath,
  longMarkdown,
  openFileTiles,
  shownFrame,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await navOnContext(page);
});

/**
 * The Context nav follows the person's focus. Focusing a file's tile selects its row and scrolls
 * the tree to it at once. A double-click on a file's tab pill reveals its workspace in the
 * Workspaces nav instead, and F2 renames the tab. The tree here is longer than its column, so a row off screen is
 * not drawn.
 */

const NAMES = Array.from({ length: 60 }, (_, i) => `note-${String(i).padStart(2, "0")}.md`);
const FILES = Object.fromEntries(NAMES.map((name) => [name, longMarkdown(name, "lanterns", 10)]));
const EARLY = "note-02.md";
const DEEP = "note-57.md";
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";

/** The nav lists `FILES` at the team's content root, and each is served from the first load on. */
async function listFiles(page: Page, slots: boolean) {
  await page.addInitScript(
    ([root, files, slots]) => {
      if (slots) {
        localStorage.setItem("mock.tilesBottomSlot", "on");
        localStorage.setItem("mock.tilesMainWorkspace", "on");
      }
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
    [CONTENT_ROOT, FILES, slots] as const,
  );
}

const row = (page: Page, name: string) => page.locator(`[data-filepath="${docPath(name)}"]`);
const selectedRows = (page: Page) =>
  page
    .locator("[data-filepath].cs-sidebar-item-selected")
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.filepath!.split("/").pop()));

/** Scrolls the nav's list to its top or bottom. */
const scrollNav = (page: Page, to: "top" | "bottom") =>
  page.evaluate((to) => {
    let el: HTMLElement | null = document.querySelector<HTMLElement>("[data-filepath]");
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
    if (el) el.scrollTop = to === "top" ? 0 : el.scrollHeight;
  }, to);

test("focusing a file's tile selects its row and scrolls the tree to it @p0", async ({ page }) => {
  test.setTimeout(150_000);
  const tree = split("row", [leaf(docKey(EARLY)), leaf(docKey(DEEP))]);
  await openFileTiles(page, tree, FILES, { before: () => listFiles(page, false) });
  await expect(row(page, EARLY)).toBeVisible({ timeout: 30_000 });

  // The deep file's tile: its row is far below the first screenful, and the tree goes to it.
  await shownFrame(page, docKey(DEEP)).click();
  await expect(row(page, DEEP)).toBeInViewport({ timeout: 10_000 });
  await expect.poll(() => selectedRows(page)).toEqual([DEEP]);

  // Scrolled away, then the early file's tile: its row shows and the selection moves.
  await scrollNav(page, "bottom");
  await expect(row(page, EARLY)).toHaveCount(0);
  await shownFrame(page, docKey(EARLY)).click();
  await expect(row(page, EARLY)).toBeInViewport({ timeout: 10_000 });
  await expect.poll(() => selectedRows(page)).toEqual([EARLY]);
});

test("a double-click on a file's tab pill reveals its workspace in the nav, and F2 renames it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await listFiles(page, true);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await page.evaluate(
    async ([app, teamKey]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      await newNamedWorkspace(teamKey, { name: "Sprint" });
    },
    [APP, TEAM_KEY] as const,
  );

  await expect(row(page, EARLY)).toBeVisible({ timeout: 30_000 });
  await row(page, EARLY).getByRole("button").first().click();
  const pill = page
    .getByTestId("file-area-tabs")
    .getByRole("tablist", { name: "Open files" })
    .getByRole("tab", { name: /^note-02/ });
  await expect(pill).toBeVisible({ timeout: 30_000 });

  // A double-click shows the tab's workspace in the Workspaces nav, and renames nothing.
  await pill.dblclick();
  const workspace = await page.evaluate(
    (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team],
    TEAM_KEY,
  );
  expect(workspace).toBeTruthy();
  const tree = page.getByRole("tree", { name: "Workspaces" });
  await expect(tree.locator(`[data-workspace-row="${workspace}"]`)).toBeInViewport({
    timeout: 30_000,
  });
  await expect(page.getByRole("textbox", { name: "Tab name" })).toHaveCount(0);

  // F2 on the tab renames it in place.
  await pill.focus();
  await page.keyboard.press("F2");
  await expect(page.getByRole("textbox", { name: "Tab name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Tab name" })).toHaveCount(0);
});
