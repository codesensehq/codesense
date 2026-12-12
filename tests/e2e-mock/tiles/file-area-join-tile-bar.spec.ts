// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * A file pill of the file area dragged onto a workspace tile's tab bar joins that tile's tab
 * group: the bar marks the gap it would drop in, and dropped, the file is the tile's shown tab at
 * that place and leaves the area. One undo step puts it back in the area.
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

test.beforeEach(({ page }) => installWorld(page));

test("a file pill dragged onto a workspace tile's tab bar joins it as the shown tab and leaves the area @p0", async ({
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

  // A file opened as the nav opens it joins the workspace's tile, which then draws a tab bar.
  expect(
    await page.evaluate(
      async ([keys, teamKey, path]) => {
        const { openFileInTiles } = await import(/* @vite-ignore */ keys);
        return openFileInTiles(teamKey, path) as boolean;
      },
      [KEYS, TEAM_KEY, docPath("plan.md")] as const,
    ),
  ).toBe(true);
  const bar = mainBar(page);
  await expect(bar).toBeVisible();
  const before = await bar.locator("[data-tile-tab]").count();
  expect(before).toBeGreaterThan(0);
  const pill = (await areaTab(page, "guide").boundingBox())!;
  const barBox = (await bar.boundingBox())!;
  const last = (await bar.locator("[data-tile-tab]").last().boundingBox())!;
  await page.mouse.move(pill.x + 20, pill.y + pill.height / 2);
  await page.mouse.down();
  await page.mouse.move(pill.x - 40, pill.y + 60, { steps: 6 });
  await page.mouse.move(last.x + last.width - 2, barBox.y + barBox.height / 2, { steps: 12 });

  // The bar marks the gap, and the hint says it joins.
  await expect(
    bar.locator("[data-tile-tab].border-accent, [data-tile-tab].border-r-2"),
  ).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toContainText("Join as tab");
  await page.mouse.up();

  // The file is the tile's shown tab, in the bar; the area no longer holds it.
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  await expect(bar.locator(`[data-tile-tab="${GUIDE}"] [role="tab"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(bar.locator("[data-tile-tab]")).toHaveCount(before + 1);
  // The tile's layout did not split: the file is a tab, not a tile.
  expect(await layout(page)).not.toContain(`"${GUIDE}"`);
});
