// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * A file that is a tab of a workspace tile's own tab group, dragged out of that bar, drops in
 * the file area as a tile of the team's own does: onto the file tabs, or, with the area closed,
 * onto the band over the top row, with the drop hint showing. It leaves the workspace tile, and
 * one ⌘Z puts it back.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
  "plan.md": longMarkdown("Plan", "orchards", 10),
};
const GUIDE = docKey("guide.md");
const NOTES = docKey("notes.md");
const KEYS = "/src/features/viewer/lib/tile-key-actions.ts";
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const URL = "/?tiles=on&persist=session";

/** Main's slot on, the nav listing `FILES` at the team's content root, each served from the page. */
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
const areaTabs = (page: Page) =>
  page.getByTestId("file-area-tabs").getByRole("tablist", { name: "Open files" });
const areaTab = (page: Page, name: string) =>
  areaTabs(page).getByRole("tab", { name: new RegExp(`^${name}`) });
const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active };
  });
/** The tile keys main's foreground layout holds, serialized. */
const layout = (page: Page) =>
  page.evaluate(
    (t) => JSON.stringify(window.__stores!.useViewerStore.getState().foregroundLayout[t] ?? null),
    TEAM_KEY,
  );
/** The workspace tile's bar in main, and the tabs it draws. */
const mainBar = (page: Page) =>
  page
    .locator(
      "[data-tile-area='main'] [data-tile-body][data-tile-shown='true'] [data-tile-frame] > [data-testid='tile-tab-bar']",
    )
    .first();

const PLAN = docKey("plan.md");

/** Opens `plan.md` as the nav does: it joins the workspace's tile as a tab of its bar. */
const joinPlan = (page: Page) =>
  page.evaluate(
    async ([keys, teamKey, path]) => {
      const { openFileInTiles } = await import(/* @vite-ignore */ keys);
      return openFileInTiles(teamKey, path) as boolean;
    },
    [KEYS, TEAM_KEY, docPath("plan.md")] as const,
  );

/** Presses `tab`'s centre and moves in steps to `to`; releases there unless `hold`. */
async function dragTabTo(page: Page, tab: Locator, to: { x: number; y: number }, hold = false) {
  const from = (await tab.boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 60, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  if (!hold) await page.mouse.up();
}

test.beforeEach(({ page }) => installWorld(page));

test("a file tab of a workspace tile's bar dragged onto the file tabs leaves the tile and becomes an area tab; one undo puts it back @p0", async ({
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
  expect(await joinPlan(page)).toBe(true);
  const planTab = mainBar(page).locator(`[data-tile-tab="${PLAN}"] [role="tab"]`);
  await expect(planTab).toBeVisible();
  const before = await layout(page);
  const strip = (await areaTab(page, "notes").boundingBox())!;

  await dragTabTo(
    page,
    planTab,
    { x: strip.x + strip.width + 40, y: strip.y + strip.height / 2 },
    true,
  );
  await expect(page.getByTestId("status-line")).toContainText("file area");
  await page.mouse.up();

  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE, NOTES, PLAN], active: PLAN });
  expect(await layout(page)).not.toContain(PLAN);

  // One step: the undo puts the tab back in the workspace tile and out of the area.
  await runShortcut(page, "viewer.undo-tile-layout");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE, NOTES], active: NOTES });
  expect(await layout(page)).toBe(before);
});

test("with the file area closed, a file tab of a workspace tile's bar dragged to the band opens the area with it; one undo closes it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  expect(await joinPlan(page)).toBe(true);
  const planTab = mainBar(page).locator(`[data-tile-tab="${PLAN}"] [role="tab"]`);
  await expect(planTab).toBeVisible();
  await expect(page.getByTestId("file-area")).toHaveCount(0);
  const before = await layout(page);
  const row = (await page.getByTestId("main-file-area-row").boundingBox())!;
  // With no top bar the closed area's band is the top of the row's right half.
  const title = { y: row.y, height: 40 };

  await dragTabTo(
    page,
    planTab,
    { x: row.x + row.width * 0.75, y: title.y + title.height / 2 },
    true,
  );
  const band = page.locator("[data-area-drop-band]");
  await expect(band).toHaveAttribute("data-live", "true");
  await expect(band).toHaveText("Move to file area");
  await expect(page.getByTestId("status-line")).toContainText("file area");
  await page.mouse.up();

  await expect.poll(() => fileArea(page)).toEqual({ tabs: [PLAN], active: PLAN });
  await expect(page.getByTestId("file-area")).toBeVisible();
  expect(await layout(page)).not.toContain(PLAN);

  await runShortcut(page, "viewer.undo-tile-layout");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [], active: null });
  expect(await layout(page)).toBe(before);
});
