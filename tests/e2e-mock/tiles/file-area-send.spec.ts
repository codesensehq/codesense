// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * Send and drag between the file area and the workspaces. A file pill's right-click menu has
 * Send to workspace ▸ with ⇧⌘S on it, listing main's workspaces (the showing one marked "here");
 * a send to the showing workspace is a new tile at its right edge, one layout step whose undo
 * gives the file back to the area; ⇧⌘S opens the same list under the shown pill with its first
 * row focused; a send to a workspace main isn't showing switches main to it; a pill dragged onto
 * main's workspace shows the drop zones and moves the file there; and Settings, which only the
 * area holds, shows the row disabled with its reason, refuses ⇧⌘S with the same words, and
 * snaps back from a drag with the not-allowed cursor and no zone lit.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
};
const GUIDE = docKey("guide.md");
const NOTES = docKey("notes.md");
const SETTINGS = "page:settings";
const SETTINGS_REASON = "Settings apply to the whole app, so they open here only.";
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
const mainSlot = (page: Page) => page.locator("[data-workspace-slot='main']");
/** The area's tabs, in the title bar's cell over it. */
const areaTabs = (page: Page) =>
  page.getByTestId("file-area-tabs").getByRole("tablist", { name: "Open files" });
const areaTab = (page: Page, name: string) =>
  areaTabs(page).getByRole("tab", { name: new RegExp(`^${name}`) });

const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active };
  });
const activeWorkspace = (page: Page) =>
  page.evaluate((t) => window.__stores!.useViewerStore.getState().activeWorkspace[t], TEAM_KEY);
/** The tile keys main's foreground layout holds, serialized. */
const layout = (page: Page) =>
  page.evaluate(
    (t) => JSON.stringify(window.__stores!.useViewerStore.getState().foregroundLayout[t] ?? null),
    TEAM_KEY,
  );

/** The area holding guide and notes, with Sprint the workspace main shows. */
async function openAreaWithTwoFiles(page: Page) {
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await navRow(page, "notes").click();
  await expect.poll(() => fileArea(page)).toMatchObject({ tabs: [GUIDE, NOTES], active: NOTES });
}

/** Seeds Settings, a tab only the area holds, as the area's shown tab. */
const seedSettings = (page: Page) =>
  page.evaluate(
    ([settings, guide]) => {
      window.__stores!.useViewerStore.setState({
        fileArea: { tabs: [guide, settings], active: settings, split: null, side: "left" },
      });
    },
    [SETTINGS, GUIDE] as const,
  );

test.beforeEach(({ page }) => installWorld(page));

test("a pill's right-click menu sends the file to the workspace main shows: a new tile at its right edge, one step the undo reverses @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  await areaTab(page, "guide").click({ button: "right" });
  const send = page.getByRole("menuitem", { name: /^Send to workspace/ });
  await expect(send).toBeVisible();
  // The key shown on the row.
  await expect(send).toContainText(/⇧⌘S|⌘⇧S|Ctrl\+Shift\+S/);
  await send.click();
  const here = page.getByRole("menuitem", { name: /^Sprint\s*here/ });
  await expect(here).toBeVisible();
  await here.click();

  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  expect(await layout(page)).toContain(GUIDE);
  await expect(page.getByTestId("status-line")).toContainText("to Sprint");

  // The workspace's layout undo reverses it: the file returns as the area's shown tab.
  await runShortcut(page, "viewer.undo-tile-layout");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES, GUIDE], active: GUIDE });
  expect(await layout(page)).not.toContain(GUIDE);
});

test("⇧⌘S opens the list under the shown pill with its first row focused; a send to a workspace main isn't showing switches main to it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  expect(await newWorkspace(page, "Review")).toBe("ws:review");
  await expect.poll(() => activeWorkspace(page)).toBe("ws:review");

  await runShortcut(page, "viewer.send-to-workspace");
  const list = page.locator("[data-send-menu]");
  await expect(list).toBeVisible();
  const rows = list.getByRole("menuitem");
  // Main's workspaces, the one showing marked here.
  await expect(rows.filter({ hasText: "Review" })).toContainText("here");
  await expect(rows.first()).toBeFocused();
  // Esc hands focus back to the pill.
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(areaTab(page, "notes")).toBeFocused();

  await runShortcut(page, "viewer.send-to-workspace");
  await page
    .locator("[data-send-menu]")
    .getByRole("menuitem", { name: /^Sprint/ })
    .click();
  await expect.poll(() => activeWorkspace(page)).toBe("ws:sprint");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE });
});

test("a pill dragged onto main's workspace shows the zones and moves the file there; the source pill stays as a placeholder until the drop @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  const pill = areaTab(page, "guide");
  const from = (await pill.boundingBox())!;
  const slot = (await mainSlot(page).boundingBox())!;
  const edge = { x: slot.x + slot.width - 12, y: slot.y + slot.height / 2 };
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 40, from.y + 60, { steps: 6 });
  await page.mouse.move(edge.x, edge.y, { steps: 12 });

  // The existing zones and drop hint, over main's workspace; the area keeps the pill, lifted.
  await expect(page.locator("[data-tile-drag-layer] [data-drop-landing]")).toBeVisible();
  await expect(page.getByTestId("status-line")).toContainText("right");
  await expect(areaTabs(page).locator("[data-tile-tab-placeholder]")).toHaveAttribute(
    "data-tile-tab",
    GUIDE,
  );
  expect((await fileArea(page)).tabs).toEqual([GUIDE, NOTES]);
  const slotWidth = (await mainSlot(page).boundingBox())!.width;

  await page.mouse.up();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  expect(await layout(page)).toContain(GUIDE);
  // The area keeps its width.
  expect(Math.abs((await mainSlot(page).boundingBox())!.width - slotWidth)).toBeLessThan(4);
});

test("Settings: Send is disabled but focusable with its reason, ⇧⌘S says the same, and a drag out lights no zone and snaps back @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  await seedSettings(page);
  const pill = areaTab(page, "Settings");
  await expect(pill).toBeVisible();

  await pill.click({ button: "right" });
  const send = page.getByRole("menuitem", { name: /^Send to workspace/ });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await expect(send).toContainText(SETTINGS_REASON);
  // The reason is the row's accessible description, said once.
  const described = await send.getAttribute("aria-describedby");
  await expect(page.locator(`[id="${described}"]`)).toHaveText(SETTINGS_REASON);
  // Still focusable: arrow keys reach it.
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => send.evaluate((el) => el === document.activeElement || el.matches(":focus")))
    .toBe(true);
  await send.click({ force: true });
  await expect(send).toBeVisible();
  await page.keyboard.press("Escape");

  await runShortcut(page, "viewer.send-to-workspace");
  await expect(page.getByTestId("status-line")).toContainText(SETTINGS_REASON);
  await expect(page.locator("[data-send-menu]")).toHaveCount(0);

  // Dragged outside the strip: the not-allowed cursor, no zone, and a snap back on release.
  const from = (await pill.boundingBox())!;
  const slot = (await mainSlot(page).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 40, from.y + 60, { steps: 6 });
  await page.mouse.move(slot.x + slot.width - 12, slot.y + slot.height / 2, { steps: 12 });
  await expect(page.locator("[data-tile-drag-layer] [data-drop-zone]")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.cursor)).toBe("not-allowed");
  await page.mouse.up();
  expect((await fileArea(page)).tabs).toEqual([GUIDE, SETTINGS]);
  await expect(page.getByTestId("status-line")).toContainText(SETTINGS_REASON);
  expect(await layout(page)).not.toContain("settings");
});

test("a file tile dragged onto the file tabs becomes a tab, and the workspace's undo puts it back @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  // Send guide into main's workspace as a tile, then drag that tile back onto the strip.
  await areaTab(page, "guide").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Send to workspace/ }).click();
  await page.getByRole("menuitem", { name: /^Sprint\s*here/ }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  const tile = page.locator(
    `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${GUIDE}"] [role="tab"]`,
  );
  await expect(tile).toBeVisible({ timeout: 30_000 });
  const from = (await tile.boundingBox())!;
  const strip = (await areaTab(page, "notes").boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 60, { steps: 6 });
  await page.mouse.move(strip.x + strip.width + 40, strip.y + strip.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES, GUIDE], active: GUIDE });
  expect(await layout(page)).not.toContain(GUIDE);

  await runShortcut(page, "viewer.undo-tile-layout");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  expect(await layout(page)).toContain(GUIDE);
});

/** Two workspaces: Sprint shown in main, Review shown in the bottom slot, with guide sent into
 *  Review's own tiles, where it is a tab of the bottom's tile. */
async function guideInBottomSlot(page: Page) {
  await openAreaWithTwoFiles(page);
  expect(await newWorkspace(page, "Review")).toBe("ws:review");
  await page.evaluate(
    ([teamKey, id]) => {
      const areas = window.__slotAreas!;
      areas.sendWorkspaceToArea(areas.workspaceScopeOf(teamKey, id)!, "bottom");
    },
    [TEAM_KEY, "ws:review"] as const,
  );
  const bottom = page.locator("[data-tile-area='bottom']");
  await expect(bottom.locator("[data-tile-host-mount]")).toBeVisible({ timeout: 30_000 });
  await areaTab(page, "guide").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Send to workspace/ }).click();
  await page.getByRole("menuitem", { name: /^Bottom/ }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  const tab = bottom.locator(`[data-tile-tab="${GUIDE}"]:visible`).first();
  await expect(tab).toBeVisible({ timeout: 30_000 });
  return { bottom, tab };
}

const slotLayout = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(window.__stores!.useViewerStore.getState().workspaceTileLayout),
  );

/** Presses at `from`, moves in steps to `to` and, unless `hold`, releases there. */
async function dragBetween(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  hold = false,
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 50, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  if (!hold) await page.mouse.up();
}

/** Drags guide's tab out of the bottom's workspace tile to the tiles' right edge, where it
 *  becomes a tile of its own. */
async function dragGuideOutToEdge(page: Page, bottom: Locator, tab: Locator, hold = false) {
  const from = (await tab.boundingBox())!;
  const body = (await bottom.locator("[data-tile-host-mount]").boundingBox())!;
  await dragBetween(
    page,
    { x: from.x + 20, y: from.y + from.height / 2 },
    { x: body.x + body.width - 12, y: body.y + body.height / 2 },
    hold,
  );
}

test("a file tile in a slot's workspace dragged onto the file tabs becomes a tab, and the slot's undo puts it back @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { bottom, tab } = await guideInBottomSlot(page);
  // The tab splits off as a tile of the slot's own tree, then that tile goes to the strip.
  await dragGuideOutToEdge(page, bottom, tab);
  const tile = bottom.locator(`[data-tile-frame="${GUIDE}"] [role="tab"]:visible`).first();
  await expect(tile).toBeVisible({ timeout: 30_000 });
  const afterSplit = await slotLayout(page);
  const from = (await tile.boundingBox())!;
  const strip = (await areaTab(page, "notes").boundingBox())!;
  await dragBetween(
    page,
    { x: from.x + 20, y: from.y + from.height / 2 },
    { x: strip.x + strip.width + 40, y: strip.y + strip.height / 2 },
  );
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES, GUIDE], active: GUIDE });
  expect(await slotLayout(page)).not.toContain(GUIDE);

  // The drop's Undo, on the status line, undoes the slot's own tree.
  await page.getByTestId("status-line").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  expect(await slotLayout(page)).toBe(afterSplit);
});

test("a file tab in a slot's workspace dragged onto a drop zone of its tiles splits off as a tile, in one undoable step @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { bottom, tab } = await guideInBottomSlot(page);
  const before = await slotLayout(page);
  await dragGuideOutToEdge(page, bottom, tab, true);
  await expect(page.locator("[data-tile-drag-layer] [data-drop-landing]").first()).toBeVisible();
  await expect(page.getByTestId("status-line")).toContainText("right");
  await page.mouse.up();
  await expect.poll(() => slotLayout(page)).not.toBe(before);
  expect(await slotLayout(page)).toContain(GUIDE);

  // The drop's Undo, on the status line, undoes the slot's own tree.
  await page.getByTestId("status-line").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => slotLayout(page)).toBe(before);
});

test("with the file area closed, a file tile dragged shows a dim band in the top row, lit and labelled over it; the drop opens the area with the file, and undo closes it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  // Guide as a tile of Sprint: open it in the area, send it to the workspace, close the area.
  await navRow(page, "guide").click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE });
  await areaTab(page, "guide").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Send to workspace/ }).click();
  await page.getByRole("menuitem", { name: /^Sprint\s*here/ }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [], active: null });
  const tile = page.locator(
    `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${GUIDE}"] [role="tab"]`,
  );
  await expect(tile).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("file-area")).toHaveCount(0);
  const before = await layout(page);
  const from = (await tile.boundingBox())!;
  const row = (await page.getByTestId("main-file-area-row").boundingBox())!;
  // With no top bar the closed area's band is the top of the row's right half.
  const title = { y: row.y, height: 40 };

  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 60, { steps: 6 });
  // Dim from the start of the drag, with no landing outline yet.
  const band = page.locator("[data-area-drop-band]");
  await expect(band).toHaveAttribute("data-live", "false");
  await expect(page.locator("[data-area-landing]")).toHaveCount(0);
  // The pointer on the row over main's right half lights it, with the area's landing outline.
  await page.mouse.move(row.x + row.width * 0.75, title.y + title.height / 2, { steps: 12 });
  await expect(band).toHaveAttribute("data-live", "true");
  await expect(band).toHaveText("Move to file area");
  await expect(page.locator("[data-area-landing]")).toBeVisible();
  await expect(page.getByTestId("status-line")).toContainText("file area");
  await page.mouse.up();

  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE });
  await expect(page.getByTestId("file-area")).toBeVisible();
  expect(await layout(page)).not.toContain(GUIDE);
  await expect(band).toHaveCount(0);

  // One step: the undo restores the tile and closes the area.
  await runShortcut(page, "viewer.undo-tile-layout");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [], active: null });
  expect(await layout(page)).toBe(before);
});

test("a main tile's tab menu has Move to file area: with the area closed it opens at once with the file shown, and one undo restores the tile and closes it @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await areaTab(page, "guide").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Send to workspace/ }).click();
  await page.getByRole("menuitem", { name: /^Sprint\s*here/ }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [], active: null });
  const tile = page.locator(
    `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${GUIDE}"] [role="tab"]`,
  );
  await expect(tile).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("file-area")).toHaveCount(0);
  const before = await layout(page);

  await tile.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to file area" }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE });
  await expect(page.getByTestId("file-area")).toBeVisible();
  expect(await layout(page)).not.toContain(GUIDE);

  await runShortcut(page, "viewer.undo-tile-layout");
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [], active: null });
  expect(await layout(page)).toBe(before);
});

test("a slot workspace tile's tab menu has Move to file area, and the slot's undo puts the tile back @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { bottom, tab } = await guideInBottomSlot(page);
  const before = await slotLayout(page);
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to file area" }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES, GUIDE], active: GUIDE });
  expect(await slotLayout(page)).not.toContain(GUIDE);
  await expect(bottom.locator(`[data-tile-tab="${GUIDE}"]:visible`)).toHaveCount(0);

  await page.getByTestId("status-line").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [NOTES], active: NOTES });
  expect(await slotLayout(page)).toBe(before);
});

test("a global-only tab (Settings) does not offer Move to file area @p0", async ({ page }) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  await seedSettings(page);
  await areaTab(page, "Settings").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Send to workspace/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Move to file area/ })).toHaveCount(0);
});
