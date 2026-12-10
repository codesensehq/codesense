// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import {
  CONTENT_ROOT,
  STORES,
  TEAM_KEY,
  docKey,
  docPath,
  focusedCell,
  longMarkdown,
  tabsOfCell,
} from "./fixtures/file-tiles";

/**
 * The file area: with main's slot on and a workspace open, a click on a nav file opens the file
 * to the left of main's workspace, at 40% of the row, in the file viewer, focused. More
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
  await page.setViewportSize({ width: 1900, height: 950 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  // The nav opens on Workspaces; the files these tests click are the Context view's.
  await page.getByRole("radio", { name: "Context" }).click();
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
/** The area's tabs, in the title bar's cell over it. */
const areaTabs = (page: Page) =>
  page.getByTestId("file-area-tabs").getByRole("tablist", { name: "Open files" });
const areaTab = (page: Page, name: string) =>
  areaTabs(page).getByRole("tab", { name: new RegExp(`^${name}`) });

/** Closes the area's shown tab by its pill's ×. */
const closeShown = (page: Page) =>
  areaTabs(page)
    .locator("[data-tile-tab]:has([aria-selected='true']) [data-tile-tab-close]")
    .click();

/** The window's file area as the store keeps it. */
const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active, split, side } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active, split, side };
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
  page.evaluate(
    () =>
      document.activeElement?.closest("[data-file-area], [data-testid='file-area-tabs']") != null,
  );

test.beforeEach(({ page }) => installWorld(page));

test("a nav click opens the file area left of main at 40% of the row, focused; more clicks add tabs, and no workspace holds it @p0", async ({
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

  // The first click: the area opens left of main, 40% of the row, the file shown and focused.
  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible();
  await expect(area(page).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
  expect(await fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE, split: null, side: "left" });
  await expect.poll(() => focusInArea(page)).toBe(true);
  const areaBox = (await area(page).boundingBox())!;
  const mainBox = (await mainSlot(page).boundingBox())!;
  expect(mainBox.x).toBeGreaterThan(areaBox.x + areaBox.width - 2);
  expect(Math.abs(areaBox.width - mainBefore * 0.4)).toBeLessThan(4);
  expect(Math.abs(mainBox.width - mainBefore * 0.6)).toBeLessThan(4);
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
  await expect(areaTabs(page).getByRole("tab")).toHaveCount(3);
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
  expect(saved.split).toBeLessThan(0.6);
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
  // A workspace opened after the reload takes the right of the area, and the area has its dragged
  // width beside it. The saved Sprint may come back with the reload, so the new one may be its
  // second.
  expect(await newWorkspace(page, "Sprint")).toMatch(/^ws:sprint(-\d+)?$/);
  await expect.poll(() => width(page, area(page))).toBeCloseTo(areaWidth, -1);

  // Closed and opened again, it opens at the dragged width.
  await closeShown(page);
  await closeShown(page);
  await expect(area(page)).toHaveCount(0);
  await navRow(page, "plan").click();
  await expect(area(page)).toBeVisible();
  await expect.poll(() => width(page, area(page))).toBeCloseTo(areaWidth, -1);
});

/** The workspace main shows. */
const activeWorkspace = (page: Page) =>
  page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] ?? null,
    TEAM_KEY,
  );

/** Opens `key` in main's tiles as a person's open does: it joins the workspace main shows. */
const openInMain = (page: Page, key: string) =>
  page.evaluate(
    async ([keys, teamKey, key]) => {
      const { openKeyInTiles } = await import(/* @vite-ignore */ keys);
      return openKeyInTiles(teamKey, key) as boolean;
    },
    [STORES.keys, TEAM_KEY, key] as const,
  );

/** Main shows workspace `id`, as a pick in the Workspaces list does. */
const showWorkspace = (page: Page, id: string) =>
  page.evaluate(
    ([teamKey, id]) =>
      window.__stores!.useViewerStore.getState().activateTrayWorkspace(teamKey, id),
    [TEAM_KEY, id] as const,
  );

const alsoOpen = (page: Page) => area(page).getByTestId("file-area-also-open");
const hint = (page: Page) => page.getByTestId("file-area-hint");

test("a file open only in a workspace not showing opens here too, under its Also open in bar; Show switches main @p0", async ({
  page,
  browserName,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  // guide.md is a tab of Review; main then shows Sprint, so Review is off screen.
  expect(await newWorkspace(page, "Review")).toBe("ws:review");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  expect(await openInMain(page, GUIDE)).toBe(true);
  await expect.poll(async () => (await tabsOfCell(page, "ws:review")).keys).toContain(GUIDE);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect.poll(() => activeWorkspace(page)).toBe("ws:sprint");

  // The click opens it here too, under one line; main does not switch.
  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible();
  expect(await fileArea(page)).toMatchObject({ tabs: [GUIDE], active: GUIDE });
  expect(await activeWorkspace(page)).toBe("ws:sprint");
  await expect(alsoOpen(page)).toBeVisible();
  await expect(alsoOpen(page).getByRole("status")).toHaveText("Also open in Review");
  const show = alsoOpen(page).getByRole("button", { name: "Show in Review", exact: true });
  await expect(show).toHaveText("Show");
  // No close button: it goes only when the other copy does.
  await expect(alsoOpen(page).getByRole("button")).toHaveCount(1);
  // It is in the tab order right after the tab strip, in the top row over the area.
  const barControls = page.getByTestId("file-area-tabs").getByRole("button");
  await barControls.last().focus();
  // WebKit moves through buttons on ⌥Tab, as Safari does.
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(show).toBeFocused();

  // With find open the bar stays on top, the find bar under it.
  await page.evaluate(async (key) => {
    const panels = "/src/features/viewer/lib/tile-file-panels.ts";
    const { setTileFilePanel } = await import(/* @vite-ignore */ panels);
    setTileFilePanel(key, "find", true);
  }, GUIDE);
  const find = area(page).getByPlaceholder("Find in document...");
  await expect(find).toBeVisible();
  const barBox = (await alsoOpen(page).boundingBox())!;
  expect((await find.boundingBox())!.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 1);
  // Its strip is the find bar's: the same height.
  const findStrip = (await find.locator("xpath=..").boundingBox())!;
  expect(Math.abs(findStrip.height - barBox.height)).toBeLessThan(1.5);

  // A file open nowhere else has no bar.
  await navRow(page, "notes").click();
  await expect.poll(() => fileArea(page)).toMatchObject({ active: NOTES });
  // (guide.md's body is kept, hidden, with its bar.)
  await expect(alsoOpen(page)).toBeHidden();
  await areaTab(page, "guide").click();
  await expect(alsoOpen(page)).toBeVisible();

  // Show: main switches to Review and the file's tab there takes focus; the area keeps its tab.
  await show.click();
  await expect.poll(() => activeWorkspace(page)).toBe("ws:review");
  await expect.poll(() => focusedCell(page)).toBe("ws:review");
  await expect.poll(async () => (await tabsOfCell(page, "ws:review")).active).toBe(GUIDE);
  expect((await fileArea(page)).tabs).toContain(GUIDE);
  await expect(alsoOpen(page)).toHaveCount(0);

  // Off screen again, the bar comes back; it goes when Review's copy closes.
  await showWorkspace(page, "ws:sprint");
  await expect.poll(() => activeWorkspace(page)).toBe("ws:sprint");
  await expect(alsoOpen(page)).toBeVisible();
  await page.evaluate(
    async ([cells, teamKey, key]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ cells);
      useTileCellTabs
        .getState()
        .update(teamKey, (all: Map<string, { keys: string[]; active: string }>) => {
          const next = new Map(all);
          const review = next.get("ws:review")!;
          const keys = review.keys.filter((k) => k !== key);
          next.set("ws:review", {
            keys,
            active: keys.includes(review.active) ? review.active : keys[0]!,
          });
          return next;
        });
    },
    [STORES.cells, TEAM_KEY, GUIDE] as const,
  );
  await expect(alsoOpen(page)).toHaveCount(0);
  expect(await activeWorkspace(page)).toBe("ws:sprint");
});

test("a file open in a workspace tile on screen is focused there, and the file area does not open @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  expect(await openInMain(page, GUIDE)).toBe(true);
  await expect.poll(async () => (await tabsOfCell(page, "ws:sprint")).keys).toContain(GUIDE);
  // Another tab of the workspace shows, and focus is elsewhere.
  expect(await openInMain(page, NOTES)).toBe(true);
  await expect.poll(async () => (await tabsOfCell(page, "ws:sprint")).active).toBe(NOTES);
  await page.locator("body").click({ position: { x: 5, y: 5 } });

  await navRow(page, "guide").click();
  await expect.poll(async () => (await tabsOfCell(page, "ws:sprint")).active).toBe(GUIDE);
  await expect.poll(() => focusedCell(page)).toBe("ws:sprint");
  await expect(area(page)).toHaveCount(0);
  expect(await fileArea(page)).toMatchObject({ tabs: [] });
});

test("hovering a nav file row outlines where the file area will open, only while it is closed @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await expect(hint(page)).toHaveCount(0);
  const rowBox = (await row(page).boundingBox())!;

  // Over a nav file row: a dashed outline on the left 40% of main's row, where the area opens.
  await navRow(page, "guide").hover();
  await expect(hint(page)).toBeVisible();
  const hintBox = (await hint(page).boundingBox())!;
  expect(Math.abs(hintBox.x - rowBox.x)).toBeLessThan(8);
  expect(Math.abs(hintBox.x + hintBox.width - (rowBox.x + rowBox.width * 0.4))).toBeLessThan(8);
  expect(await hint(page).evaluate((el) => getComputedStyle(el).borderStyle)).toBe("dashed");
  // Nothing moved: main still has the whole row.
  expect(Math.abs((await width(page, mainSlot(page))) - rowBox.width)).toBeLessThan(4);
  // Off the row it goes.
  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  await expect(hint(page)).toHaveCount(0);

  // The click opens the area where the outline was; with the area open, hovering draws nothing.
  await navRow(page, "guide").hover();
  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible();
  const areaBox = (await area(page).boundingBox())!;
  expect(Math.abs(areaBox.x - hintBox.x)).toBeLessThan(10);
  await navRow(page, "notes").hover();
  await expect(hint(page)).toHaveCount(0);
});

test("with no workspace open, a nav click opens the file area filling main and makes no workspace; one opened then sits beside the area @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  const workspaces = () =>
    page.evaluate(
      (teamKey) =>
        (window.__stores!.useViewerStore.getState().workspaces[teamKey] ?? []).map(
          (w: { id: string }) => w.id,
        ),
      TEAM_KEY,
    );
  expect(await workspaces()).toEqual([]);
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  const rowBox = (await row(page).boundingBox())!;

  // The outline covers the whole of main: the area will fill it.
  await navRow(page, "guide").hover();
  await expect(hint(page)).toBeVisible();
  expect(Math.abs((await hint(page).boundingBox())!.x - rowBox.x)).toBeLessThan(8);

  await navRow(page, "guide").click();
  await expect(area(page)).toBeVisible();
  await expect(area(page).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
  const areaBox = (await area(page).boundingBox())!;
  expect(Math.abs(areaBox.x - rowBox.x)).toBeLessThan(2);
  expect(Math.abs(areaBox.width - rowBox.width)).toBeLessThan(2);
  await expect(mainSlot(page)).toBeHidden();
  await expect(page.getByTestId("file-area-edge")).toHaveCount(0);
  // No Untitled workspace was made.
  await page.waitForTimeout(500);
  expect(await workspaces()).toEqual([]);

  // The bar leads with the new-workspace button, before the file tabs.
  const plus = page.getByTestId("file-area-tabs").getByTestId("strip-new-workspace");
  await expect(plus).toBeVisible();
  const plusBox = (await plus.boundingBox())!;
  expect(plusBox.x).toBeLessThan((await areaTab(page, "guide").boundingBox())!.x);

  // A workspace opened then takes the right of the area, which keeps its tab.
  await plus.click();
  await expect.poll(async () => (await workspaces()).length).toBe(1);
  await expect(mainSlot(page)).toBeVisible();
  await expect(plus).toHaveCount(0);
  const mainBox = (await mainSlot(page).boundingBox())!;
  const after = (await area(page).boundingBox())!;
  expect(mainBox.x).toBeGreaterThan(after.x + after.width - 2);
  expect(await fileArea(page)).toMatchObject({ tabs: [GUIDE], active: GUIDE });
});
