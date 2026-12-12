// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * The file area's header maximize button and its metadata panel keys. The box button in the file
 * tabs' cell expands the area over main's row and restores it, as the expand key (⇧⌘M) does while
 * focus is in the area; its tooltip shows that key and `aria-pressed` follows the state. A hotkey
 * toggles the shown file's Metadata band, its × closes it, and the tab's ⋯ still opens it.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
};
const GUIDE = docKey("guide.md");
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const URL = "/?tiles=on&persist=session";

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

const newWorkspace = (page: Page, name: string) =>
  page.evaluate(
    async ([app, teamKey, name]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      return (await newNamedWorkspace(teamKey, { name })) as string | null;
    },
    [APP, TEAM_KEY, name] as const,
  );

const expandButton = (page: Page) => page.getByRole("button", { name: "Expand file area" });
const metadataBand = (page: Page) => page.getByRole("region", { name: "Document metadata editor" });
const areaTab = (page: Page) =>
  page.getByTestId("file-area-tabs").getByRole("tablist", { name: "Open files" });
const mainSlot = (page: Page) => page.locator("[data-workspace-slot='main']");

async function openAreaWithFile(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  const row = page.locator(`[data-filepath="${docPath("guide.md")}"]`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "guide", exact: true }).click();
  await expect(page.getByTestId("file-area")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__stores!.useViewerStore.getState().fileArea.active))
    .toBe(GUIDE);
}

/** Puts keyboard focus on the area's shown tab, where the area's keys act. */
const focusArea = (page: Page) => areaTab(page).getByRole("tab", { selected: true }).focus();

test.beforeEach(({ page }) => installWorld(page));

test("the header box button and the expand key both expand the area and restore it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithFile(page);
  const area = page.getByTestId("file-area");
  const narrow = (await area.boundingBox())!.width;
  await expect(expandButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(mainSlot(page)).toBeVisible();

  // Its tooltip shows the key the expand action is bound to.
  await expandButton(page).hover();
  await expect(page.getByRole("tooltip")).toContainText(/Expand\s.*M/);

  await expandButton(page).click();
  await expect(expandButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await area.boundingBox())!.width).toBeGreaterThan(narrow * 1.4);
  await expect(mainSlot(page)).toBeHidden();

  await expandButton(page).click();
  await expect(expandButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await area.boundingBox())!.width).toBeCloseTo(narrow, -1);
  await expect(mainSlot(page)).toBeVisible();

  // The same state through the registered expand key, with focus in the area.
  await focusArea(page);
  await runShortcut(page, "viewer.toggle-terminal-zoom");
  await expect(expandButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(mainSlot(page)).toBeHidden();
  await focusArea(page);
  await runShortcut(page, "viewer.toggle-terminal-zoom");
  await expect(expandButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(mainSlot(page)).toBeVisible();
});

test("the metadata hotkey opens and closes the band, × closes it, and the tab's ⋯ still opens it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithFile(page);
  await expect(metadataBand(page)).toHaveCount(0);

  await focusArea(page);
  await runShortcut(page, "viewer.toggle-file-metadata");
  await expect(metadataBand(page)).toBeVisible();
  await focusArea(page);
  await runShortcut(page, "viewer.toggle-file-metadata");
  await expect(metadataBand(page)).toHaveCount(0);

  await focusArea(page);
  await runShortcut(page, "viewer.toggle-file-metadata");
  await expect(metadataBand(page)).toBeVisible();
  await metadataBand(page).getByRole("button", { name: "Close metadata" }).click();
  await expect(metadataBand(page)).toHaveCount(0);

  await areaTab(page)
    .locator("xpath=ancestor::*[@data-testid='tile-tab-bar']")
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitemcheckbox", { name: "Metadata" }).click();
  await expect(metadataBand(page)).toBeVisible();
});
