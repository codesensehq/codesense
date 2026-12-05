// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import {
  CONTENT_ROOT,
  TEAM_KEY,
  docKey,
  docPath,
  focusedCell,
  longMarkdown,
} from "./fixtures/file-tiles";

/**
 * The file area: with main's slot on and a workspace open, a click on a nav file opens the file
 * to the right of main's workspace, at half of main's width, in the file viewer, focused. More
 * clicks add tabs after the shown one, a file already a tab shows again, and the area belongs to
 * no workspace: a workspace switch keeps it and no layout holds it. Closing a tab shows its left
 * neighbour, else its right; closing the last closes the area, main takes its width back and
 * focus goes back to its tile; ⇧⌘T brings the tab and the area back. The area's tabs, shown tab
 * and dragged width come back after a restart (the mock keeps the app state through a reload
 * with `?persist=session`).
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
  "plan.md": longMarkdown("Plan", "orchards", 10),
};
const GUIDE = docKey("guide.md");
const NOTES = docKey("notes.md");
const PLAN = docKey("plan.md");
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
const mainSlot = (page: Page) => page.locator("[data-workspace-slot='main']");
const row = (page: Page) => page.getByTestId("main-file-area-row");
const areaTab = (page: Page, name: string) =>
  area(page).getByRole("tab", { name: new RegExp(`^${name}`) });

/** Closes the area's shown tab by its ×. */
const closeShown = (page: Page) =>
  area(page)
    .getByRole("button", { name: /^Close / })
    .click();

/** The window's file area as the store keeps it. */
const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active, split } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active, split };
  });

/** Every layout the team's workspaces and foreground keep, serialized. */
const layouts = (page: Page) =>
  page.evaluate((teamKey) => {
    const s = window.__stores!.useViewerStore.getState();
    return JSON.stringify([
      s.foregroundLayout[teamKey] ?? null,
      s.foregroundLayoutByRail[teamKey] ?? null,
      s.workspaceTileLayout,
    ]);
  }, TEAM_KEY);

const width = async (page: Page, locator: ReturnType<Page["locator"]>) =>
  (await locator.boundingBox())?.width ?? 0;

/** Whether keyboard focus is inside the file area. */
const focusInArea = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest("[data-file-area]") != null);

test.beforeEach(({ page }) => installWorld(page));

test("a nav click opens the file area beside main at half its width, focused; more clicks add tabs, and no workspace holds it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(mainSlot(page)).toBeVisible();
  const nav = page.locator(`[data-filepath="${docPath("guide.md")}"]`);
  await expect(nav).toBeVisible({ timeout: 30_000 });
  const rowX = (await row(page).boundingBox())!.x;
  const mainBefore = await width(page, mainSlot(page));
  const layoutBefore = await layouts(page);

  // The first click: the area opens right of main, half of main's width, the file shown and
  // focused.
  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible();
  await expect(area(page).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
  expect(await fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE, split: null });
  await expect.poll(() => focusInArea(page)).toBe(true);
  const areaBox = (await area(page).boundingBox())!;
  const mainBox = (await mainSlot(page).boundingBox())!;
  expect(areaBox.x).toBeGreaterThan(mainBox.x + mainBox.width - 2);
  expect(Math.abs(areaBox.width - mainBefore / 2)).toBeLessThan(4);
  expect(Math.abs(mainBox.width - mainBefore / 2)).toBeLessThan(4);
  // The nav column keeps its width, and the workspace's layout is as it was.
  expect((await row(page).boundingBox())!.x).toBe(rowX);
  expect(await layouts(page)).toBe(layoutBefore);

  // More clicks: each adds a tab after the shown one; a file already a tab shows again.
  await navRow(page, "notes").click();
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [GUIDE, NOTES], active: NOTES });
  await areaTab(page, "guide").click();
  await navRow(page, "plan").click();
  await expect
    .poll(() => fileArea(page))
    .toMatchObject({ tabs: [GUIDE, PLAN, NOTES], active: PLAN });
  await navRow(page, "guide").click();
  await expect
    .poll(() => fileArea(page))
    .toMatchObject({ tabs: [GUIDE, PLAN, NOTES], active: GUIDE });
  await expect(area(page).getByRole("tab")).toHaveCount(3);
  await expect.poll(() => focusInArea(page)).toBe(true);

  // A workspace switch keeps the area and its tabs; no layout ever holds them.
  expect(await newWorkspace(page, "Review")).toBe("ws:review");
  await expect
    .poll(() =>
      page.evaluate((t) => window.__stores!.useViewerStore.getState().activeWorkspace[t], TEAM_KEY),
    )
    .toBe("ws:review");
  await expect(area(page)).toBeVisible();
  expect(await fileArea(page)).toMatchObject({ tabs: [GUIDE, PLAN, NOTES], active: GUIDE });
  const held = await layouts(page);
  for (const key of [GUIDE, PLAN, NOTES]) expect(held).not.toContain(key);
});

test("closing a tab shows its left neighbour, else its right; the last closes the area and main takes its width back; ⇧⌘T reopens it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  const rowWidth = await width(page, row(page));
  // The workspace's tile has the focus before the area takes it.
  await expect.poll(() => focusedCell(page)).toBe("ws:sprint");
  for (const name of ["guide", "notes", "plan"]) await navRow(page, name).click();
  await expect
    .poll(() => fileArea(page))
    .toMatchObject({ tabs: [GUIDE, NOTES, PLAN], active: PLAN });

  // The shown middle tab hands over to its left neighbour.
  await areaTab(page, "notes").click();
  await closeShown(page);
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [GUIDE, PLAN], active: GUIDE });
  // The shown first tab has none on its left: its right one shows.
  await closeShown(page);
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [PLAN], active: PLAN });

  // The last tab closes the area: main has the row again, and focus is back in its tile.
  await closeShown(page);
  await expect(area(page)).toHaveCount(0);
  await expect.poll(() => width(page, mainSlot(page))).toBeGreaterThan(rowWidth - 4);
  await expect.poll(() => focusInArea(page)).toBe(false);
  await expect.poll(() => focusedCell(page)).toBe("ws:sprint");

  // ⇧⌘T reopens what closed last, the area with it.
  await runShortcut(page, "viewer.reopen-closed-tab");
  await expect(area(page)).toBeVisible();
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [PLAN], active: PLAN });
  await expect(area(page).getByText("Paragraph 1 about orchards.")).toBeVisible({
    timeout: 30_000,
  });
});

test("after a restart the file area comes back with its tabs, shown tab and dragged width, and the width stays for its next open @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await navRow(page, "notes").click();
  await areaTab(page, "guide").click();
  // The divider, dragged by its keys: the area grows.
  const edge = page.getByTestId("file-area-edge");
  await edge.focus();
  for (let i = 0; i < 6; i += 1) await edge.press("ArrowRight");
  await expect.poll(async () => (await fileArea(page)).split).not.toBeNull();
  const saved = await fileArea(page);
  expect(saved.split).toBeLessThan(0.5);
  expect(saved).toMatchObject({ tabs: [GUIDE, NOTES], active: GUIDE });
  const areaWidth = await width(page, area(page));

  // The app state is saved a moment after a change; the reload reads it back.
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(area(page)).toBeVisible({ timeout: 30_000 });
  expect(await fileArea(page)).toEqual(saved);
  await expect(area(page).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(() => width(page, area(page))).toBeCloseTo(areaWidth, -1);

  // Closed and opened again, it opens at the dragged width. (The mock keeps no workspace through
  // a reload: one is opened again for the nav click to land beside.)
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await closeShown(page);
  await closeShown(page);
  await expect(area(page)).toHaveCount(0);
  await navRow(page, "plan").click();
  await expect(area(page)).toBeVisible();
  await expect.poll(() => width(page, area(page))).toBeCloseTo(areaWidth, -1);
});
