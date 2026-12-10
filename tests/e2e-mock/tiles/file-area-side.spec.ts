// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * The file area's side and width: a nav file click opens it on the left at about 40% of the row;
 * its ⋯ moves it to the other side, the side persists through a restart, "Reset width to 40%"
 * and a double-click on its divider put the width back.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
  "plan.md": longMarkdown("Plan", "orchards", 10),
};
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

/** Opens a named workspace on the team, the one main shows. */
const newWorkspace = (page: Page, name: string) =>
  page.evaluate(
    async ([app, teamKey, name]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      return (await newNamedWorkspace(teamKey, { name })) as string | null;
    },
    [APP, TEAM_KEY, name] as const,
  );

const area = (page: Page) => page.getByTestId("file-area");
const mainSlot = (page: Page) => page.locator("[data-workspace-slot='main']");
const row = (page: Page) => page.getByTestId("main-file-area-row");
const edge = (page: Page) => page.getByTestId("file-area-edge");
const navRow = (page: Page, name: string) =>
  page
    .locator(`[data-filepath="${docPath(`${name}.md`)}"]`)
    .getByRole("button", { name, exact: true });

const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { side, split } = window.__stores!.useViewerStore.getState().fileArea;
    return { side, split };
  });

/** The area's share of the row, 0..1. */
const share = async (page: Page) =>
  (await area(page).boundingBox())!.width / (await row(page).boundingBox())!.width;

/** Picks `name` from the area's ⋯. */
async function pickMore(page: Page, name: string) {
  // The divider's tooltip, open while it holds focus, covers the cell's end.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 400);
  await page
    .getByTestId("file-area-tabs")
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitem", { name }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

async function openArea(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible({ timeout: 30_000 });
}

test.beforeEach(({ page }) => installWorld(page));

test("a nav click opens the file area on the left at about 40%; its ⋯ moves it right, that persists, and resets put the width back @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openArea(page);
  expect(await fileArea(page)).toEqual({ side: "left", split: null });
  const areaBox = (await area(page).boundingBox())!;
  const mainBox = (await mainSlot(page).boundingBox())!;
  expect(mainBox.x).toBeGreaterThan(areaBox.x + areaBox.width - 2);
  expect(Math.abs((await share(page)) - 0.4)).toBeLessThan(0.01);

  // Dragged wider by its keys, then put back by the ⋯ row.
  await edge(page).focus();
  for (let i = 0; i < 6; i += 1) await edge(page).press("ArrowRight");
  await expect.poll(async () => (await fileArea(page)).split).not.toBeNull();
  expect(await share(page)).toBeGreaterThan(0.43);
  await pickMore(page, "Reset width to 40%");
  await expect.poll(async () => (await fileArea(page)).split).toBeNull();
  await expect.poll(() => share(page)).toBeCloseTo(0.4, 1);

  // Moved to the right, it sits after main, and a restart keeps it there.
  await pickMore(page, "Move to the right");
  await expect.poll(async () => (await fileArea(page)).side).toBe("right");
  const right = (await area(page).boundingBox())!;
  const main = (await mainSlot(page).boundingBox())!;
  expect(right.x).toBeGreaterThan(main.x + main.width - 2);
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(area(page)).toBeVisible({ timeout: 30_000 });
  expect((await fileArea(page)).side).toBe("right");

  // Back to the left from its ⋯.
  await pickMore(page, "Move to the left");
  await expect.poll(async () => (await fileArea(page)).side).toBe("left");
});

test("a double-click on the divider resets the width to 40% @p0", async ({ page }) => {
  test.setTimeout(180_000);
  await openArea(page);
  await edge(page).focus();
  for (let i = 0; i < 8; i += 1) await edge(page).press("ArrowRight");
  await expect.poll(async () => (await fileArea(page)).split).not.toBeNull();
  expect(await share(page)).toBeGreaterThan(0.44);
  await edge(page).dblclick();
  await expect.poll(async () => (await fileArea(page)).split).toBeNull();
  await expect.poll(() => share(page)).toBeCloseTo(0.4, 1);
});
