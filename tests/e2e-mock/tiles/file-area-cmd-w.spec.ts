// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import {
  CONTENT_ROOT,
  TEAM_KEY,
  docKey,
  docPath,
  focusedCell,
  longMarkdown,
} from "./fixtures/file-tiles";

/**
 * ⌘W and the focus accent with focus in the file area: the area draws the focus edge a focused
 * tile draws and the workspace's tile gives its edge up, and ⌘W closes the area's shown tab, not
 * a tile or a workspace tab. With focus back in a tile, the edge moves back and ⌘W closes there.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
  "plan.md": longMarkdown("Plan", "orchards", 10),
};
const GUIDE = docKey("guide.md");
const NOTES = docKey("notes.md");
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const URL = "/?tiles=on&persist=session";

/** Main's slot on, the nav listing `FILES` at the team's content root, and each served from the
 *  page from its first load on, so a restored tab reads its file as it mounts. */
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
/** The area's tabs, in the title bar's cell over it. */
const areaTabs = (page: Page) =>
  page.getByTestId("file-area-tabs").getByRole("tablist", { name: "Open files" });
const areaTab = (page: Page, name: string) =>
  areaTabs(page).getByRole("tab", { name: new RegExp(`^${name}`) });

/** The window's file area as the store keeps it. */
const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active, split, side } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active, split, side };
  });

/** The focus edge the area draws, and the one the workspace's tile draws. */
const newWorkspaceCount = (page: Page) =>
  page.evaluate(
    (t) => window.__stores!.useViewerStore.getState().workspaces[t]?.length ?? 0,
    TEAM_KEY,
  );

const areaEdge = (page: Page) => page.locator("[data-file-area] [data-tile-focused]");
const workspaceEdge = (page: Page) =>
  page.locator("[data-tile-frame='ws:sprint'][data-tile-focused]");

test.beforeEach(({ page }) => installWorld(page));

test("a pressed file tab takes the focus edge from the workspace, ⌘W closes it there, and a tile takes the edge back @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await navRow(page, "notes").click();
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [GUIDE, NOTES], active: NOTES });
  await expect(area(page).getByText("Paragraph 1 about harbours.")).toBeVisible({
    timeout: 30_000,
  });

  // Focus in the workspace's tile: it has the edge, the area has none.
  await page.mouse.click(1100, 300);
  await expect.poll(() => focusedCell(page)).toBe("ws:sprint");
  await expect(workspaceEdge(page).first()).toBeVisible();
  await expect(areaEdge(page)).toHaveCount(0);

  // Pressing the area's other tab shows it and moves the edge: the area has it, the workspace not.
  await areaTab(page, "guide").click();
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [GUIDE, NOTES], active: GUIDE });
  await expect(areaEdge(page).first()).toBeVisible();
  await expect(workspaceEdge(page)).toHaveCount(0);

  // ⌘W closes the area's shown tab, and no tile or workspace tab.
  const tilesBefore = await page.locator("[data-tile-frame]:not([data-file-area] *)").count();
  await page.keyboard.press("Meta+w");
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [NOTES], active: NOTES });
  await expect(page.locator("[data-tile-frame='ws:sprint']").first()).toBeVisible();
  expect(await page.locator("[data-tile-frame]:not([data-file-area] *)").count()).toBe(tilesBefore);
  expect(await newWorkspaceCount(page)).toBe(1);
  // The area keeps the edge on the tab that took its place.
  await expect(areaEdge(page).first()).toBeVisible();
  await expect(workspaceEdge(page)).toHaveCount(0);

  // Focus in the tile again: the edge moves back.
  await page.mouse.click(1100, 300);
  await expect.poll(() => focusedCell(page)).toBe("ws:sprint");
  await expect(workspaceEdge(page).first()).toBeVisible();
  await expect(areaEdge(page)).toHaveCount(0);
  expect((await fileArea(page)).tabs).toEqual([NOTES]);
});
