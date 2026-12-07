// SPDX-License-Identifier: MIT
import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * The two global panes, the bottom and the right (`tilesRightSlot`, which brings the bottom slot):
 * each is Hidden, Shown (in Cover or Split) or Full screen. ⌘\ and ⌘J show and hide the bottom and
 * the right; ⌘⇧\ and ⌥⌘J fill the window with them, in either mode, and back returns to the old
 * size. One fills the window at a time, so ⌥⌘J then ⌘⇧\ moves it from right to bottom. Esc never
 * changes the layout. A relaunch brings each back as it was.
 */

const TEAM_KEY = "acme/widgets:default";
const PANEL_MODULE = "/src/shared/stores/panel-behaviour.ts";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => localStorage.setItem("mock.tilesRightSlot", "on"));
});

const column = (page: Page) => page.getByTestId("right-slot-column");
const rightFull = (page: Page) => page.getByTestId("right-slot-fullscreen");
const upperRow = (page: Page) => page.getByTestId("workbench-upper-row");
const section = (page: Page) => page.getByTestId("terminal-section");
const expand = (page: Page) => page.getByRole("button", { name: /^Expand right area/ });

/** Launches with the right pane bound to a workspace and both panes shown. `persist` keeps the
 *  app state the window saves, as a relaunch reads it. */
async function launch(page: Page, persist = false) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?agents=team&tiles=on${persist ? "&persist=session" : ""}`);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(expand(page)).toBeVisible();
  await expand(page).click();
  await page.getByRole("button", { name: /^Right pane: / }).click();
  const option = page
    .getByRole("listbox")
    .locator("[role=option]:not([aria-disabled=true])")
    .first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(column(page).locator("[data-tile-host]").first()).toBeVisible();
}

type State = "hidden" | "shown" | "fullscreen";
const store = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores!.useViewerStore.getState();
    return {
      layoutMode: s.layoutMode,
      rightOpen: s.rightPaneOpen,
      rightFull: s.settings.panels?.right?.fullscreen === true,
      bottomRatio: s.terminalSplitRatio,
      rightRatio: s.rightPaneRatio,
    };
  });
const bottomState = async (page: Page): Promise<State> => {
  const { layoutMode } = await store(page);
  return layoutMode === "console" ? "fullscreen" : layoutMode === "viewer" ? "hidden" : "shown";
};
const rightState = async (page: Page): Promise<State> => {
  const s = await store(page);
  return !s.rightOpen ? "hidden" : s.rightFull ? "fullscreen" : "shown";
};
const states = async (page: Page) => [await bottomState(page), await rightState(page)];
const expectStates = (page: Page, bottom: State, right: State) =>
  expect.poll(() => states(page)).toEqual([bottom, right]);

/** Sets both panes' mode, as their Settings rows and menus do. */
const setModes = (page: Page, mode: "over" | "push") =>
  page.evaluate(
    async ([module, mode]) => {
      const { setPanelMode } = await import(/* @vite-ignore */ module);
      setPanelMode("bottom", mode);
      setPanelMode("right", mode);
    },
    [PANEL_MODULE, mode] as const,
  );

/** Presses a pane key from outside any terminal, as the app's menu takes it wherever focus is. */
async function press(page: Page, chord: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press(chord);
}
const BOTTOM_TOGGLE = "ControlOrMeta+Backslash";
const BOTTOM_FULL = "ControlOrMeta+Shift+Backslash";
const RIGHT_TOGGLE = "ControlOrMeta+j";
const RIGHT_FULL = "ControlOrMeta+Alt+j";

test("⌘\\ and ⌘J show and hide the bottom and the right, each its own @p0", async ({ page }) => {
  await launch(page);
  await expectStates(page, "shown", "shown");
  await press(page, BOTTOM_TOGGLE);
  await expectStates(page, "hidden", "shown");
  await press(page, RIGHT_TOGGLE);
  await expectStates(page, "hidden", "hidden");
  await press(page, BOTTOM_TOGGLE);
  await expectStates(page, "shown", "hidden");
  await press(page, RIGHT_TOGGLE);
  await expectStates(page, "shown", "shown");
});

for (const mode of ["over", "push"] as const) {
  test(`⌘⇧\\ and ⌥⌘J fill the window, and back returns to the old size (${mode}) @p0`, async ({
    page,
  }) => {
    await launch(page);
    await setModes(page, mode);
    const sizes = async () => {
      const { bottomRatio, rightRatio } = await store(page);
      return { bottomRatio, rightRatio };
    };
    const saved = await sizes();
    const window_ = page.viewportSize()!;

    await press(page, BOTTOM_FULL);
    await expectStates(page, "fullscreen", "shown");
    // Main and the divider give way: the section fills the column under the title bar.
    await expect(upperRow(page)).toBeHidden();
    await expect
      .poll(async () => (await section(page).boundingBox())?.height ?? 0)
      .toBeGreaterThan(window_.height - 140);
    expect(await sizes()).toEqual(saved);
    await press(page, BOTTOM_FULL);
    await expectStates(page, "shown", "shown");
    await expect(upperRow(page)).toBeVisible();
    expect(await sizes()).toEqual(saved);

    await press(page, RIGHT_FULL);
    await expectStates(page, "shown", "fullscreen");
    await expect(rightFull(page)).toHaveAttribute("data-fullscreen", "true");
    expect((await rightFull(page).boundingBox())!.width).toBeGreaterThan(1500);
    expect(await sizes()).toEqual(saved);
    await press(page, RIGHT_FULL);
    await expectStates(page, "shown", "shown");
    await expect(rightFull(page)).toHaveAttribute("data-fullscreen", "false");
    expect(await sizes()).toEqual(saved);
    // Back at the old width, not the full one.
    expect((await column(page).boundingBox())!.width).toBeLessThan(1000);
  });
}

test("⌥⌘J then ⌘⇧\\ moves the full screen from right to bottom @p0", async ({ page }) => {
  await launch(page);
  await press(page, RIGHT_FULL);
  await expectStates(page, "shown", "fullscreen");
  await press(page, BOTTOM_FULL);
  await expectStates(page, "fullscreen", "shown");
  await expect(rightFull(page)).toHaveAttribute("data-fullscreen", "false");
  await press(page, RIGHT_FULL);
  await expectStates(page, "shown", "fullscreen");
});

test("a hidden pane's toggle during the other's full screen returns it to Shown and shows this one @p0", async ({
  page,
}) => {
  await launch(page);
  await press(page, RIGHT_TOGGLE);
  await press(page, BOTTOM_FULL);
  await expectStates(page, "fullscreen", "hidden");
  await press(page, RIGHT_TOGGLE);
  await expectStates(page, "shown", "shown");
});

test("Esc never changes the layout @p0", async ({ page }) => {
  await launch(page);
  for (const [chord, expected, pane] of [
    [BOTTOM_FULL, ["fullscreen", "shown"], section(page)],
    [BOTTOM_FULL, ["shown", "shown"], section(page)],
    [RIGHT_FULL, ["shown", "fullscreen"], rightFull(page)],
  ] as const) {
    await press(page, chord);
    await expectStates(page, ...expected);
    await page.keyboard.press("Escape");
    // Focus in the pane too, where its own Esc handlers listen.
    await pane.click({ position: { x: 40, y: 90 }, force: true });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    expect(await states(page)).toEqual(expected);
  }
});

test("a relaunch brings the bottom back full screen, with the right hidden @p0", async ({
  page,
}) => {
  await launch(page, true);
  await setModes(page, "over");
  await press(page, RIGHT_TOGGLE);
  await press(page, BOTTOM_FULL);
  await expectStates(page, "fullscreen", "hidden");
  const before = await store(page);

  // Let the save land, then relaunch reading it.
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expectStates(page, "fullscreen", "hidden");
  expect(await store(page)).toMatchObject({ bottomRatio: before.bottomRatio });
  await expect(upperRow(page)).toBeHidden();
  const modes = await page.evaluate(
    () => window.__stores!.useViewerStore.getState().settings.panels,
  );
  expect(modes).toMatchObject({ bottom: { mode: "over" }, right: { mode: "over" } });
  // Back from the restored full screen returns to the saved size.
  await press(page, BOTTOM_FULL);
  await expectStates(page, "shown", "hidden");
  expect((await store(page)).bottomRatio).toBe(before.bottomRatio);
});
