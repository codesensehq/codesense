// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY as DOCS_TEAM_KEY,
  docKey,
  docPath,
  longMarkdown,
  openFileTiles,
  serveHtmlFrames,
  shownFrame,
} from "./fixtures/file-tiles";
import type { Locator } from "@playwright/test";

import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { leaf, split } from "./fixtures/tile-host";

/**
 * The bottom of the window as a workspace slot (`tilesBottomSlot`, with tiles on): the workspace
 * bar is its top row, the dock and the tiles sit under it, and ⌘\ hides and shows it as it did
 * the pane. Its top edge resizes it up over main to main's 80px floor and collapses it as the pane's
 * border did, staying as the way back while it is hidden; the size is the saved split. A file, an agent and a
 * terminal open into it and work there, and a running terminal's close asks first. A saved
 * full-screen CLI starts it full screen, and ⌘⇧\ gives main back; a saved hidden one starts it hidden.
 *
 * With main's slot on too (`tilesMainWorkspace`), main is the primary area: the foreground's tiles,
 * bar and opens are main's, and the bottom, bound to nothing, is its one line.
 */

// The agents world's team, whose content workspace runs a shell, and one worker agent.
const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SHELL = "demo-shell";
const WORKER = "scout";
const AGENT_KEY = `agent:${ORG}:default/${WORKER}`;
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";
const STORE = "/src/shared/stores/viewer-store.ts";
const SLOT_FLOOR = 160;
const MAIN_FLOOR = 80;

// Every test here runs with the slot's setting on, whatever project runs it.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mock.tilesBottomSlot", "on"));
});
test.beforeEach(({ page }) => skipForemanLanding(page));

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });
const slotOn = (page: Page) =>
  page.evaluate(
    () => window.__stores?.useViewerStore.getState().terminalLayout.bottomSlot === true,
  );

async function openSlot(page: Page, query = "") {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?agents=team&tiles=on${query}`);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => slotOn(page)).toBe(true);
}

/** Boots with the bottom panel's mode saved: pushing main up, its default, or over main. */
const savedBottomMode = (page: Page, mode: "over" | "push") =>
  page.addInitScript((mode) => {
    const w = window as unknown as { __mockAppState?: (state: string) => string };
    const before = w.__mockAppState;
    w.__mockAppState = (text) => {
      const state = JSON.parse(before ? before(text) : text);
      state.viewer ??= {};
      state.viewer.settings = { ...(state.viewer.settings ?? {}), panels: { bottom: { mode } } };
      return JSON.stringify(state);
    };
  }, mode);
const bottomMode = (page: Page) => section(page).getAttribute("data-panel-mode");

/** Switches the bottom to open over main through its edge's menu, as a person does. */
async function openOverMain(page: Page) {
  await edge(page).click({ button: "right" });
  await page
    .getByTestId("panel-mode-menu-bottom")
    .getByRole("menuitemradio", { name: "Opens over main" })
    .click();
  await expect.poll(() => bottomMode(page)).toBe("over");
}

const section = (page: Page) => page.getByTestId("terminal-section");
const mainFrame = (page: Page) => page.locator("[data-workspace-slot='main']");
/** Where the foreground's tiles draw: main's slot while it is on, else the bottom. */
const place = async (page: Page) => ((await mainSlotOn(page)) ? mainFrame(page) : section(page));
/** The tile host's place, as `hostPlaces` names it. */
const hostPlace = async (page: Page) => ((await mainSlotOn(page)) ? "main" : "slot");
const edge = (page: Page) => page.getByRole("separator", { name: "Resize bottom" });
/** The hidden slot's kept top edge, which opens it again. */
const keptEdge = (page: Page) => page.getByRole("button", { name: /^Expand bottom slot/ });
const bar = (page: Page) => page.getByTestId("workspace-bar-chrome");
const height = async (page: Page, testId: string) =>
  (await page.getByTestId(testId).boundingBox())!.height;
/** Whether `locator` draws inside the foreground's place (tile bodies draw in a layer over the
 *  host, not in it). */
const inSlot = async (page: Page, locator: Locator) => {
  const box = (await locator.boundingBox())!;
  const slot = (await (await place(page)).boundingBox())!;
  return box.y >= slot.y - 1 && box.y + box.height <= slot.y + slot.height + 1;
};
const splitRatio = (page: Page) =>
  page.evaluate(() => window.__stores!.useViewerStore.getState().terminalSplitRatio);

/** Drags the slot's top edge to `y` in the viewport. */
async function dragEdgeTo(page: Page, y: number) {
  const box = (await edge(page).boundingBox())!;
  const x = box.x + box.width / 2;
  // From off the edge, so the hover starts even when the last drag left the pointer on it.
  await page.mouse.move(x, box.y - 40);
  await page.mouse.move(x, box.y + box.height / 2);
  // Pressed once the hover settles, as a hand would: the shared divider's tip, in its first frame,
  // has not been placed yet and can take a press made in that same frame.
  await expect(page.getByRole("tooltip", { name: /drag to resize/ })).toBeVisible();
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(x, (box.y + y) / 2, { steps: 4 });
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.up();
}

type InvokeWindow = Window & {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  __saves?: Array<{ state: string; patch: boolean }>;
};

/** Records every save the app makes from now on. (This world serves a fixed saved state, so the
 *  saves are laid over it, as the backend merges them, to make the next launch's.) */
const recordSaves = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as InvokeWindow;
    w.__saves = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === "save_app_state" && typeof args?.state === "string")
        w.__saves!.push({ state: args.state, patch: Boolean(args.patch) });
      return invoke(cmd, args);
    };
  });

/** What the next launch would read: the served state with every recorded save laid over it. */
const savedState = (page: Page) =>
  page.evaluate(async (module) => {
    const { applyFieldPatch } = await import(/* @vite-ignore */ module);
    const w = window as unknown as InvokeWindow;
    let state = String(await w.__TAURI_INTERNALS__.invoke("load_app_state", {}));
    for (const save of w.__saves ?? [])
      state = save.patch
        ? JSON.stringify(applyFieldPatch(JSON.parse(state), JSON.parse(save.state)))
        : save.state;
    return state;
  }, "/src/shared/lib/field-patch.ts");

/** Reloads as a restart would: the next launch reads what this one saved. */
async function relaunch(page: Page) {
  const saved = await savedState(page);
  await page.addInitScript((text) => {
    (window as unknown as { __mockAppState: (state: string) => string }).__mockAppState = () =>
      text;
  }, saved);
  await page.reload();
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await expect.poll(() => slotOn(page)).toBe(true);
}

/** `openTerminalInTile`, as the nav's open, a Move to ▸ or a drop calls it. */
const openInTile = (
  page: Page,
  ref: Record<string, unknown>,
  target: Record<string, unknown>,
  withSessions = false,
) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, ref, target, withSessions]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const rows = withSessions ? useInboxSessionsStore.getState().sessions : null;
      return openTerminalInTile(teamKey, ref, target, rows) as { status: string; key?: string };
    },
    [TILES, SESSIONS, TEAM_KEY, ref, target, withSessions] as const,
  );

/** Each mounted tile host: in main's slot, in the bottom slot, or anywhere else. */
const hostPlaces = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-tile-host-mount]")].map((el) =>
      el.closest("[data-workspace-slot='main']")
        ? "main"
        : el.closest("[data-bottom-slot]")
          ? "slot"
          : "elsewhere",
    ),
  );

test("the bottom is the slot: the bar on top, the tiles under it, and ⌘⇧\\ fills the window with it @p0", async ({
  page,
}) => {
  await openSlot(page);
  await expect(section(page)).toHaveAttribute("data-bottom-slot", "true");
  if (await mainSlotOn(page)) {
    // Main holds the one tile host and the bar above it; the empty bottom keeps its split, its
    // empty state under its ▾ row, with its edge, and nothing hides main.
    expect(await hostPlaces(page)).toEqual(["main"]);
    await expect(
      page.getByRole("button", { name: "Bottom pane: no workspace. Pick a workspace" }),
    ).toBeVisible();
    await expect(section(page).locator("[data-slot-area-empty]")).toBeVisible();
    await expect(section(page).getByTestId("agents-dock")).toHaveCount(0);
    await expect(edge(page)).toBeVisible();
    await expect.poll(() => height(page, "terminal-section")).toBeGreaterThan(SLOT_FLOOR + 40);
    await expect(section(page).getByTestId("workspace-bar-chrome")).toHaveCount(0);
    // With no top bar the bar is main's own, at its foot, under main's tiles and over the bottom.
    await expect(page.getByTestId("title-bar")).toHaveCount(0);
    const strip = mainFrame(page).getByTestId("workspace-bar-chrome");
    await expect(strip).toBeVisible();
    const stripBox = (await strip.boundingBox())!;
    const hostBox = (await page.locator("[data-tile-host-mount]").boundingBox())!;
    expect(stripBox.y).toBeGreaterThanOrEqual(hostBox.y + hostBox.height - 1);
    // ⌘⇧\ fills the window with the slot, hiding main; the same key gives main its height back.
    // From outside any terminal, since off macOS a terminal's ⌘\ answers to ⌘⇧\.
    const before = (await mainFrame(page).boundingBox())!.height;
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect(mainFrame(page)).toBeHidden();
    expect(await page.evaluate(() => window.__stores!.useViewerStore.getState().layoutMode)).toBe(
      "console",
    );
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect(mainFrame(page)).toBeVisible();
    expect((await mainFrame(page).boundingBox())!.height).toBeCloseTo(before, 0);
    await expect(
      page.getByRole("button", { name: "Bottom pane: no workspace. Pick a workspace" }),
    ).toBeVisible();
    return;
  }
  expect(await hostPlaces(page)).toEqual(["slot"]);
  // One slot component holds the bar and the tile host; no Agents column sits beside it.
  const slot = page.locator("[data-workspace-slot='bottom']");
  await expect(slot.locator("[data-tile-host-mount]")).toHaveCount(1);
  await expect(slot.getByTestId("workspace-bar-chrome")).toHaveCount(1);
  await expect(slot.getByTestId("agents-dock")).toHaveCount(0);
  await expect(section(page).getByTestId("agents-dock")).toHaveCount(0);

  // The bar is the slot's top row, above the tiles, and the window's bottom is the slot's.
  const strip = bar(page);
  await expect(strip).toBeVisible();
  expect(await strip.evaluate((el) => Boolean(el.closest("[data-bottom-slot]")))).toBe(true);
  const stripBox = (await strip.boundingBox())!;
  const hostBox = (await page.locator("[data-tile-host-mount]").boundingBox())!;
  expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(hostBox.y + 1);
  const sectionBox = (await section(page).boundingBox())!;
  expect(sectionBox.y + sectionBox.height).toBeGreaterThan(950 - 40);

  // The edge is a separator: ⌘⇧\ fills the window with the slot, and back returns its height.
  await expect(edge(page)).not.toHaveAttribute("aria-expanded");
  const before = await height(page, "terminal-section");
  // From outside the slot's terminal, which answers ⌘⇧\ as its ⌘\ off macOS.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+Shift+Backslash");
  await expect(page.getByTestId("workbench-viewer-region")).toBeHidden();
  await expect(section(page)).toBeVisible();
  expect(await height(page, "terminal-section")).toBeGreaterThan(before + 100);
  await page.keyboard.press("ControlOrMeta+Shift+Backslash");
  await expect(page.getByTestId("workbench-viewer-region")).toBeVisible();
  expect(await height(page, "terminal-section")).toBeCloseTo(before, 0);
  expect(await hostPlaces(page)).toEqual(["slot"]);
});

test("⌘\\ hides the slot, giving main the column, and shows it again @p0", async ({ page }) => {
  // Pushing main up, so main gives the slot its place.
  await savedBottomMode(page, "push");
  await openSlot(page);
  await expect.poll(() => bottomMode(page)).toBe("push");
  const layoutMode = () =>
    page.evaluate(() => window.__stores!.useViewerStore.getState().layoutMode);
  const mainBox = async () =>
    (await (
      (await mainSlotOn(page)) ? mainFrame(page) : page.getByTestId("workbench-viewer-region")
    ).boundingBox())!;
  await expect(edge(page)).toBeVisible();
  const shown = await height(page, "terminal-section");
  expect(shown).toBeGreaterThan(0);
  const mainShown = (await mainBox()).height;

  // From outside the terminal, as the app's menu takes the key wherever focus is (in this mock,
  // with no native menu, a focused terminal keeps it).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(layoutMode).toBe("viewer");
  // Hidden: the slot keeps no height and no resize edge, and main pushes down over its place.
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(0, 0);
  await expect(edge(page)).toHaveCount(0);
  expect((await mainBox()).height).toBeGreaterThan(mainShown + shown - 20);
  // Its top edge stays as the way back (with main as the team view, the bar hides with it).
  await expect(keptEdge(page)).toBeVisible();
  await expect(keptEdge(page)).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(layoutMode).not.toBe("viewer");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(shown, 0);
  await expect(edge(page)).toBeVisible();
  expect((await mainBox()).height).toBeCloseTo(mainShown, 0);
});

test("its top edge resizes it within both floors, and the size survives a relaunch @p0", async ({
  page,
}) => {
  // Pushing main up, so main's height shows its floor.
  await savedBottomMode(page, "push");
  await openSlot(page);
  await recordSaves(page);
  const start = await height(page, "terminal-section");
  const box = (await edge(page).boundingBox())!;

  // 120px up grows the slot by 120px, written once as the saved split.
  await dragEdgeTo(page, box.y + box.height / 2 - 120);
  await expect.poll(() => height(page, "terminal-section")).toBeGreaterThan(start + 115);
  const grown = await height(page, "terminal-section");
  expect(grown).toBeLessThan(start + 125);
  const ratio = await splitRatio(page);
  // The size is the saved split (saves are debounced).
  await expect
    .poll(async () => JSON.parse(await savedState(page)).viewer?.cliChrome?.splitRatio)
    .toBe(ratio);

  await relaunch(page);
  expect(await splitRatio(page)).toBe(ratio);
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(grown, -1);

  // Down to 100px, over the snap point: the slot stops at its floor.
  const bottom = (await section(page).boundingBox())!;
  await dragEdgeTo(page, bottom.y + bottom.height - 100);
  await expect.poll(() => height(page, "terminal-section")).toBeGreaterThanOrEqual(SLOT_FLOOR - 1);
  expect(await height(page, "terminal-section")).toBeLessThan(SLOT_FLOOR + 20);
  await expect(section(page)).toBeVisible();

  // Up past main's: the slot grows over main, which keeps its 80px floor.
  await dragEdgeTo(page, 5);
  await expect.poll(() => height(page, "workbench-viewer-region")).toBeLessThan(MAIN_FLOOR + 3);
  expect(await height(page, "workbench-viewer-region")).toBeGreaterThanOrEqual(MAIN_FLOOR - 1);

  // The keyboard: Home is the slot's own floor, End main's.
  await edge(page).focus();
  await edge(page).press("Home");
  await expect(edge(page)).toHaveAttribute("aria-valuenow", String(SLOT_FLOOR));
  await edge(page).press("End");
  await expect.poll(() => height(page, "workbench-viewer-region")).toBeLessThan(MAIN_FLOOR + 3);
});

test("by default it pushes main up; opened over main, main keeps the column, the slot draws over its foot @p0", async ({
  page,
}) => {
  await openSlot(page);
  await expect.poll(() => bottomMode(page)).toBe("push");
  await openOverMain(page);
  // The column (the slot's parent: main's row beside the right area is shorter) less the edge's
  // 1px line, which stays in the flow.
  const column = async () => {
    const main = page.getByTestId("workbench-viewer-region");
    return (
      (await main.evaluate(
        () =>
          document
            .querySelector('[data-testid="terminal-section"]')!
            .parentElement!.getBoundingClientRect().height,
      )) - 1
    );
  };
  // Main keeps the whole column; the slot sits over its foot, its edge on the slot's top.
  await expect
    .poll(async () => height(page, "workbench-viewer-region"))
    .toBeCloseTo(await column(), 0);
  const main = (await page.getByTestId("workbench-viewer-region").boundingBox())!;
  const slot = (await section(page).boundingBox())!;
  expect(slot.height).toBeGreaterThanOrEqual(SLOT_FLOOR - 1);
  // Both end at the column's foot, the slot past main by the edge's line.
  expect(slot.y + slot.height).toBeCloseTo(main.y + main.height + 1, 0);
  const edgeBox = (await edge(page).boundingBox())!;
  expect(Math.abs(edgeBox.y + edgeBox.height / 2 - slot.y)).toBeLessThanOrEqual(1.5);
  // It paints over main: what draws at its middle is the slot's.
  const x = slot.x + slot.width / 2;
  const y = slot.y + slot.height / 2;
  expect(
    await page.evaluate(
      ([x, y]) =>
        Boolean(
          document.elementFromPoint(x, y)?.closest("[data-bottom-slot], [data-tile-area='bottom']"),
        ),
      [x, y] as const,
    ),
  ).toBe(true);

  // Resized, main still keeps the column.
  await dragEdgeTo(page, edgeBox.y + edgeBox.height / 2 - 120);
  await expect.poll(() => height(page, "terminal-section")).toBeGreaterThan(slot.height + 115);
  expect(await height(page, "workbench-viewer-region")).toBeCloseTo(await column(), 0);

  // What it covers stays reachable: with the slot's top over the Workspaces list's last row, the
  // list scrolls that row clear of the slot.
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const tree = page.locator("[data-nav-pane='workspaces'] [role='tree']");
  const rows = tree.locator("[data-workspace-row]");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(1);
  const last = (await rows.last().boundingBox())!;
  await dragEdgeTo(page, last.y + last.height / 2);
  await expect
    .poll(async () => (await section(page).boundingBox())!.y)
    .toBeLessThan(last.y + last.height);
  const covering = (await section(page).boundingBox())!;
  expect(covering.y).toBeGreaterThan((await rows.first().boundingBox())!.y);
  await tree.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const scrolled = (await rows.last().boundingBox())!;
  expect(scrolled.y + scrolled.height).toBeLessThanOrEqual(covering.y + 1);

  // ⌘\ hides it, as pushing does: main takes the column down to the kept edge, its way back.
  // Shown again, it is over main at its size.
  const shown = await height(page, "terminal-section");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(0, 0);
  const hiddenMain = (await page.getByTestId("workbench-viewer-region").boundingBox())!;
  const kept = (await keptEdge(page).boundingBox())!;
  expect(Math.abs(hiddenMain.y + hiddenMain.height - kept.y)).toBeLessThanOrEqual(1.5);
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(shown, 0);
  expect(await height(page, "workbench-viewer-region")).toBeCloseTo(await column(), 0);
});

test("its edge's menu switches it to open over main and back, saved @p1", async ({ page }) => {
  await openSlot(page);
  await recordSaves(page);
  // The column less the edge's 1px line, which stays in the flow.
  const column =
    (await page
      .getByTestId("workbench-viewer-region")
      .evaluate(
        () =>
          document
            .querySelector('[data-testid="terminal-section"]')!
            .parentElement!.getBoundingClientRect().height,
      )) - 1;
  await edge(page).click({ button: "right" });
  const menu = page.getByTestId("panel-mode-menu-bottom");
  await expect(menu.getByRole("menuitemradio", { name: "Pushes main up" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await menu.getByRole("menuitemradio", { name: "Opens over main" }).click();
  await expect.poll(() => bottomMode(page)).toBe("over");
  // Main keeps the column.
  await expect.poll(() => height(page, "workbench-viewer-region")).toBeCloseTo(column, 0);
  await expect
    .poll(async () => JSON.parse(await savedState(page)).viewer?.settings?.panels)
    .toEqual({ bottom: { mode: "over" } });

  await edge(page).click({ button: "right" });
  await page
    .getByTestId("panel-mode-menu-bottom")
    .getByRole("menuitemradio", { name: "Pushes main up" })
    .click();
  await expect.poll(() => bottomMode(page)).toBe("push");
  // Main gives the slot its place.
  const slot = await height(page, "terminal-section");
  await expect.poll(() => height(page, "workbench-viewer-region")).toBeLessThan(column - slot + 10);
  await expect
    .poll(async () => JSON.parse(await savedState(page)).viewer?.settings?.panels)
    .toEqual({ bottom: { mode: "push" } });
});

/** The tile keys under the bottom slot, and the workspace it is bound to. */
const bottomTiles = (page: Page) =>
  page.evaluate(async (module) => {
    const { useSlotAreas } = await import(/* @vite-ignore */ module);
    const keys = [...document.querySelectorAll("[data-bottom-slot] [data-tile-key]")].map((el) =>
      el.getAttribute("data-tile-key"),
    );
    return { keys: keys.sort(), bound: useSlotAreas.getState().bindings.bottom ?? null };
  }, "/src/features/shell/slots/slot-areas.ts");

test("its top edge collapses it and opens it again: a click, Enter, or a drag under 40px @p1", async ({
  page,
}) => {
  await openSlot(page);
  const layoutMode = () =>
    page.evaluate(() => window.__stores!.useViewerStore.getState().layoutMode);
  const shown = await height(page, "terminal-section");
  const ratio = await splitRatio(page);
  const tiles = await bottomTiles(page);

  // A click collapses it; its edge stays as the way back, and a click opens it at its height.
  await edge(page).click();
  await expect.poll(layoutMode).toBe("viewer");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(0, 0);
  await expect(keptEdge(page)).toBeVisible();
  await expect(keptEdge(page)).toHaveAttribute("aria-expanded", "false");
  await keptEdge(page).click();
  await expect.poll(layoutMode).not.toBe("viewer");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(shown, 0);
  expect(await bottomTiles(page)).toEqual(tiles);

  // Enter on the edge, then ⌘\ from outside it: one hidden state.
  await edge(page).focus();
  await edge(page).press("Enter");
  await expect.poll(layoutMode).toBe("viewer");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(layoutMode).not.toBe("viewer");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(shown, 0);

  // Dragged under 40px it previews collapsed, and the release collapses it, keeping its height.
  const box = (await edge(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const sectionBox = (await section(page).boundingBox())!;
  await page.mouse.move(x, box.y - 40);
  await page.mouse.move(x, box.y + box.height / 2);
  await expect(page.getByRole("tooltip", { name: /drag to resize/ })).toBeVisible();
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(x, sectionBox.y + sectionBox.height - 10, { steps: 8 });
  await expect(page.getByRole("status").filter({ hasText: "Release to collapse" })).toHaveCount(1);
  await expect.poll(() => height(page, "terminal-section")).toBeLessThan(5);
  await page.mouse.up();
  await expect.poll(layoutMode).toBe("viewer");
  await expect(keptEdge(page)).toBeVisible();
  expect(await splitRatio(page)).toBe(ratio);
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(shown, 0);
  expect(await bottomTiles(page)).toEqual(tiles);
});

test("hidden with focus in it, focus goes to main, and shown, back to the slot @p1", async ({
  page,
}) => {
  await openSlot(page);
  const layoutMode = () =>
    page.evaluate(() => window.__stores!.useViewerStore.getState().layoutMode);
  const focusIn = (selector: string) =>
    page.evaluate((sel) => document.activeElement?.closest(sel) != null, selector);
  const mainSelector = (await mainSlotOn(page))
    ? "[data-workspace-slot='main']"
    : "[data-viewer-content]";
  // From a control in the slot's section, as a terminal keeps ⌘\ in this mock.
  await section(page).locator("button:visible").first().focus();
  expect(await focusIn("[data-testid='terminal-section']")).toBe(true);
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(layoutMode).toBe("viewer");
  await expect.poll(() => focusIn(mainSelector)).toBe(true);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect.poll(layoutMode).not.toBe("viewer");
  // Beside main's slot the empty bottom's picker takes it back.
  await expect
    .poll(() => focusIn("[data-testid='terminal-section'], [data-tile-area='bottom']"))
    .toBe(true);
});

test("on a window too short for both floors, main keeps its 80px and the slot the rest, neither clipped @p1", async ({
  page,
}) => {
  await savedBottomMode(page, "push");
  await openSlot(page);
  // A column under the two floors, whether or not the window draws a top bar above it (main as a
  // slot draws none, so the column is the window's whole height).
  await page.setViewportSize({ width: 1600, height: 230 });
  const boxes = () =>
    page.evaluate(() => {
      const main = document.querySelector('[data-testid="workbench-viewer-region"]')!;
      const rect = (el: Element) => el.getBoundingClientRect();
      const column = rect(
        document.querySelector('[data-testid="terminal-section"]')!.parentElement!,
      );
      const slot = rect(document.querySelector('[data-testid="terminal-section"]')!);
      return {
        column: column.height,
        overflow: Math.round(slot.bottom - column.bottom),
        main: rect(main).height,
        slot: slot.height,
      };
    });
  await expect.poll(async () => (await boxes()).overflow).toBeLessThanOrEqual(0);
  const { column, main, slot } = await boxes();
  expect(column).toBeLessThan(SLOT_FLOOR + MAIN_FLOOR);
  // The slot's floor gives way first: main keeps its 80px, the slot (an empty bottom held at its
  // floor too) the rest.
  expect(main).toBeGreaterThanOrEqual(MAIN_FLOOR - 1);
  expect(main).toBeLessThan(MAIN_FLOOR + 3);
  expect(slot).toBeGreaterThan(column - MAIN_FLOOR - 3);
  await expect(section(page)).toBeVisible();
});

test("opened over main, it draws over what main layers over its own content @p1", async ({
  page,
}) => {
  await openSlot(page);
  await openOverMain(page);
  // A layer of main's own, as an overlay or a corner card is, high in main's stacking order and
  // reaching past main's foot.
  await page.getByTestId("workbench-viewer-region").evaluate((main) => {
    const layer = document.createElement("div");
    layer.setAttribute("data-testid", "main-layer");
    layer.style.cssText = "position:fixed;inset:0;z-index:50;background:rgb(200,0,0)";
    main.appendChild(layer);
  });
  const slot = (await section(page).boundingBox())!;
  const x = slot.x + slot.width / 2;
  const y = slot.y + slot.height / 2;
  const at = ([x, y]: readonly [number, number]) => {
    const el = document.elementFromPoint(x, y);
    return {
      slot: Boolean(el?.closest("[data-bottom-slot], [data-tile-area='bottom']")),
      layer: Boolean(el?.closest("[data-testid='main-layer']")),
    };
  };
  // Over main, the layer covers main; at the slot's middle, the slot draws. The point is at main's
  // left edge: with main's workspace on, its tile frame draws over the rest of main's top.
  const above = (await page.getByTestId("workbench-viewer-region").boundingBox())!;
  expect(await page.evaluate(at, [above.x + 20, above.y + 20] as const)).toMatchObject({
    layer: true,
  });
  expect(await page.evaluate(at, [x, y] as const)).toEqual({ slot: true, layer: false });
});

test("a size at main's floor survives a relaunch, main keeping its 80px @p1", async ({ page }) => {
  // Pushing main up, so main's height shows its floor.
  await savedBottomMode(page, "push");
  await openSlot(page);
  await recordSaves(page);
  await edge(page).focus();
  await edge(page).press("End");
  await expect.poll(() => height(page, "workbench-viewer-region")).toBeLessThan(MAIN_FLOOR + 3);
  const ratio = await splitRatio(page);
  // Main's floor is under a tenth of this column: the split a pane's bounds would not keep.
  expect(ratio).toBeLessThan(0.1);
  await expect
    .poll(async () => JSON.parse(await savedState(page)).viewer?.cliChrome?.splitRatio)
    .toBe(ratio);

  await relaunch(page);
  expect(await splitRatio(page)).toBe(ratio);
  await expect.poll(() => height(page, "workbench-viewer-region")).toBeLessThan(MAIN_FLOOR + 3);
  expect(await height(page, "workbench-viewer-region")).toBeGreaterThanOrEqual(MAIN_FLOOR - 1);
});

test("opened over main and grown to main's floor, a shorter window leaves main its 80px @p1", async ({
  page,
}) => {
  await openSlot(page);
  await openOverMain(page);
  // What main shows above the slot, and how far the slot runs past the column's foot.
  const shown = () =>
    page.evaluate(() => {
      const main = document.querySelector('[data-testid="workbench-viewer-region"]')!;
      const column = document
        .querySelector('[data-testid="terminal-section"]')!
        .parentElement!.getBoundingClientRect();
      const slot = document.querySelector('[data-testid="terminal-section"]')!;
      const top = slot.getBoundingClientRect();
      return {
        main: Math.round(top.top - main.getBoundingClientRect().top),
        overflow: Math.round(top.bottom - column.bottom),
      };
    });
  await edge(page).focus();
  await edge(page).press("End");
  await expect.poll(async () => (await shown()).main).toBeLessThan(MAIN_FLOOR + 3);

  await page.setViewportSize({ width: 1600, height: 500 });
  await expect.poll(async () => (await shown()).overflow).toBeLessThanOrEqual(0);
  const { main } = await shown();
  expect(main).toBeGreaterThanOrEqual(MAIN_FLOOR - 1);
  expect(main).toBeLessThan(MAIN_FLOOR + 3);
});

test("a terminal opens into the slot, echoes, moves with its session and asks before a running close @p0", async ({
  page,
}) => {
  await openSlot(page);
  await holdLayout(page, TEAM_KEY);
  expect(
    await openInTile(
      page,
      { kind: "shell", tabId: SHELL },
      { beside: CONTENT_WS, axis: "row", side: "after" },
    ),
  ).toEqual({ status: "opened", key: SHELL });
  const tile = page.locator(`[data-tile-body="${SHELL}"]`);
  const display = tile.locator(`[data-focus-pane="${SHELL}"] .xterm`);
  await expect(display).toHaveCount(1);
  expect(await inSlot(page, display)).toBe(true);

  // Typed keys reach its PTY. Clicked at its top: beside main's slot the tile is main's, clear of
  // the bottom even when it opens over main's lower part.
  await display.click({ position: { x: 20, y: 10 } });
  await page.keyboard.type("ls");
  await expect
    .poll(() =>
      page.evaluate(
        (session) =>
          (window as unknown as { __mockPtyWrites: [string, string][] }).__mockPtyWrites
            .filter(([s]) => s === session)
            .map(([, data]) => data)
            .join(""),
        SHELL,
      ),
    )
    .toContain("ls");

  // A move keeps the one display and its session.
  await display.evaluate((el) => {
    (window as unknown as { shellDisplay: Element }).shellDisplay = el;
  });
  await page.evaluate(
    ([store, teamKey, key, beside]) =>
      import(/* @vite-ignore */ store).then(({ useViewerStore }) =>
        useViewerStore.getState().placeWorkspaceTile(teamKey, key, {
          targetWorkspaceId: beside,
          axis: "row",
          side: "before",
        }),
      ),
    [STORE, TEAM_KEY, SHELL, CONTENT_WS] as const,
  );
  await expect(display).toHaveCount(1);
  expect(
    await display.evaluate(
      (el) => (window as unknown as { shellDisplay: Element }).shellDisplay === el,
    ),
  ).toBe(true);

  // A running job: the close asks; Cancel keeps it, End ends it.
  await page.evaluate(
    (session) =>
      (
        window as unknown as { __mockTerminalRun(session: string, command: string | null): void }
      ).__mockTerminalRun(session, "sleep 100"),
    SHELL,
  );
  // The tab's own close, not the group header's "Close tile group".
  const close = tile.getByRole("button", { name: /^Close (?!tile group$)/ });
  const dialog = page.getByTestId("end-confirm-dialog");
  await close.click();
  await expect(dialog.getByTestId("end-confirm-running")).toContainText("sleep 100");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(display).toHaveCount(1);
  await close.click();
  await dialog.getByRole("button", { name: "End", exact: true }).click();
  await expect(page.locator(`[data-focus-pane="${SHELL}"] .xterm`)).toHaveCount(0);
  await expect(section(page)).toBeVisible();
});

test("an agent opens into the slot with its Chat and CLI rows @p1", async ({ page }) => {
  await openSlot(page, "&worker=1");
  await holdLayout(page, TEAM_KEY);
  await expect
    .poll(() =>
      openInTile(
        page,
        { kind: "agent", org: ORG, team: "default", name: WORKER },
        { beside: CONTENT_WS, axis: "row", side: "after" },
        true,
      ),
    )
    .toMatchObject({ status: "opened", key: AGENT_KEY });
  const tile = page.locator(`[data-tile-body="${AGENT_KEY}"]`);
  await expect(tile).toHaveCount(1);
  expect(await inSlot(page, tile)).toBe(true);
  // An agent tile's Chat and CLI are the first rows of its tab's ⋯, not a switch in the bar.
  const more = page
    .getByTestId("tile-tab-bar")
    .filter({ has: page.locator(`[data-tile-tab="${AGENT_KEY}"]`) })
    .getByRole("button", { name: /^More for/ });
  const row = (view: "Chat" | "CLI") =>
    page.getByRole("menuitemcheckbox", { name: new RegExp(`^${view}`) });
  await more.click();
  await expect(row("Chat")).toHaveAttribute("aria-checked", "true");
  await row("CLI").click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await more.click();
  await expect(row("CLI")).toHaveAttribute("aria-checked", "true");
  await expect(row("Chat")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(tile.getByPlaceholder("Message Scout")).toBeHidden();
});

test("a file opens into the slot and scrolls there @p1", async ({ page }) => {
  test.setTimeout(120_000);
  const paper = docKey("paper.md");
  await openFileTiles(page, leaf(paper), {
    "guide.md": longMarkdown("Guide", "lanterns", 80),
    "paper.md": longMarkdown("Paper", "ribbons", 10),
  });
  await expect.poll(() => slotOn(page)).toBe(true);
  expect(
    await page.evaluate(
      async ([keys, teamKey, path]) => {
        const { openFileInTiles } = await import(/* @vite-ignore */ keys);
        return openFileInTiles(teamKey, path, undefined, { preview: false }) as boolean;
      },
      [STORES.keys, DOCS_TEAM_KEY, docPath("guide.md")] as const,
    ),
  ).toBe(true);
  // It opens as a tab in the focused tile, the only one.
  const frame = shownFrame(page, paper);
  await expect(frame.getByRole("tab", { name: "guide.md", selected: true })).toBeVisible();
  await expect(frame.getByText("Paragraph 1 about lanterns.")).toBeVisible({ timeout: 30_000 });
  expect(await inSlot(page, frame)).toBe(true);
  const far = frame.getByText("Paragraph 40 about lanterns.");
  await expect(far).not.toBeInViewport();
  await frame.getByText("Paragraph 1 about lanterns.").hover();
  await expect(async () => {
    await page.mouse.wheel(0, 600);
    await expect(far).toBeInViewport({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
});

test("opened over main's slot, a Markdown tile and a code tile in main scroll their last line clear of it @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const paper = docKey("paper.md");
  const code = Array.from({ length: 200 }, (_, i) => `const line${i} = ${i};`).join("\n");
  await openFileTiles(page, leaf(paper), {
    "paper.md": longMarkdown("Paper", "ribbons", 80),
    "long.ts": `${code}\n`,
  });
  await expect.poll(() => slotOn(page)).toBe(true);
  // Only with main as a slot do main's tile bodies draw outside main, in the body layer.
  test.skip(!(await mainSlotOn(page)), "main's tiles draw in main's slot only with it on");
  await openOverMain(page);
  await expect(section(page)).toBeVisible();
  const frame = shownFrame(page, paper);

  /** Scrolls `scroller` to its end; `last` then ends above the slot's top. */
  const clearsTheSlot = async (scroller: Locator, last: Locator) => {
    const slotTop = (await section(page).boundingBox())!.y;
    // The tile runs under the slot, so its foot is covered.
    expect((await frame.boundingBox())!.y + (await frame.boundingBox())!.height).toBeGreaterThan(
      slotTop + 40,
    );
    await expect(async () => {
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      const box = (await last.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(slotTop + 1);
    }).toPass({ timeout: 15_000 });
  };

  await expect(frame.getByText("Paragraph 0 about ribbons.")).toBeVisible({ timeout: 30_000 });
  await clearsTheSlot(
    frame.locator(".cs-under-bottom-pad").first(),
    frame.getByText("Paragraph 79 about ribbons."),
  );

  expect(
    await page.evaluate(
      async ([keys, teamKey, path]) => {
        const { openFileInTiles } = await import(/* @vite-ignore */ keys);
        return openFileInTiles(teamKey, path, undefined, { preview: false }) as boolean;
      },
      [STORES.keys, DOCS_TEAM_KEY, docPath("long.ts")] as const,
    ),
  ).toBe(true);
  await expect(frame.getByRole("tab", { name: "long.ts", selected: true })).toBeVisible();
  const scroller = frame.locator(".cm-scroller");
  await expect(scroller).toBeVisible({ timeout: 30_000 });
  await clearsTheSlot(scroller, frame.locator(".cm-line", { hasText: "const line199 = 199;" }));
});

test("opened over main's slot, an HTML tile ends above it, and a tile that stops short of main's foot is not padded @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const guide = docKey("guide.md");
  const html = docKey("page.html");
  const notes = docKey("notes.md");
  await openFileTiles(
    page,
    split("row", [leaf(html), split("column", [leaf(guide), leaf(notes)])]),
    {
      "guide.md": longMarkdown("Guide", "lanterns", 80),
      "notes.md": longMarkdown("Notes", "reeds", 10),
    },
    {
      before: () => serveHtmlFrames(page, `<p id="last" style="margin-top:3000px">Last row</p>`),
    },
  );
  await expect.poll(() => slotOn(page)).toBe(true);
  if (!(await mainSlotOn(page))) await page.unrouteAll({ behavior: "ignoreErrors" });
  test.skip(!(await mainSlotOn(page)), "main's tiles draw in main's slot only with it on");
  await openOverMain(page);
  await expect(section(page)).toBeVisible();
  const slotTop = (await section(page).boundingBox())!.y;

  const top = shownFrame(page, guide);
  const foot = shownFrame(page, html);
  await expect(top.getByText("Paragraph 0 about lanterns.")).toBeVisible({ timeout: 30_000 });
  const iframe = page.locator(`[data-tile-body="${html}"] [data-tile-frame="${html}"] iframe`);
  await expect(iframe).toBeVisible({ timeout: 30_000 });

  // The tile at main's foot runs under the slot; its frame ends above it.
  expect((await foot.boundingBox())!.y + (await foot.boundingBox())!.height).toBeGreaterThan(
    slotTop + 40,
  );
  await expect(async () => {
    const box = (await iframe.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(slotTop + 1);
  }).toPass({ timeout: 15_000 });

  // The tile above it stops short of the slot, so nothing of the slot's height pads it.
  const above = await top.boundingBox();
  expect(above!.y + above!.height).toBeLessThan(slotTop);
  const spacer = await top
    .locator(".cs-under-bottom-pad")
    .first()
    .evaluate((el) => getComputedStyle(el, "::after").height);
  expect(spacer).toBe("0px");
});

/** Boots with these CLI settings saved. */
const savedCliChrome = (page: Page, cliChrome: Record<string, unknown>) =>
  page.addInitScript((chrome) => {
    (window as unknown as { __mockAppState: (state: string) => string }).__mockAppState = (
      text,
    ) => {
      const state = JSON.parse(text);
      state.viewer ??= {};
      state.viewer.cliChrome = { ...(state.viewer.cliChrome ?? {}), ...chrome };
      return JSON.stringify(state);
    };
  }, cliChrome);

test("a saved hidden CLI starts the slot hidden, with a way back on screen @p1", async ({
  page,
}) => {
  await savedCliChrome(page, { layoutMode: "viewer", visible: false, splitRatio: 0.6 });
  await openSlot(page);
  const layoutMode = () =>
    page.evaluate(() => window.__stores!.useViewerStore.getState().layoutMode);
  expect(await layoutMode()).toBe("viewer");
  await expect.poll(() => height(page, "terminal-section")).toBeCloseTo(0, 0);
  await expect(edge(page)).toHaveCount(0);
  // Its kept top edge opens it.
  await expect(keptEdge(page)).toBeVisible();
  await keptEdge(page).click();
  await expect.poll(layoutMode).not.toBe("viewer");
  await expect(edge(page)).toBeVisible();
  await expect(keptEdge(page)).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
  expect(await splitRatio(page)).toBe(0.6);
  // At the saved size.
  await expect.poll(() => height(page, "terminal-section")).toBeGreaterThan(SLOT_FLOOR + 100);
});

test("a saved full screen CLI is the slot's full screen, and back returns the saved size @p1", async ({
  page,
}) => {
  await savedCliChrome(page, { layoutMode: "console", visible: true, splitRatio: 0.6 });
  await openSlot(page);
  const state = () =>
    page.evaluate(() => {
      const s = window.__stores!.useViewerStore.getState();
      return { layoutMode: s.layoutMode, ratio: s.terminalSplitRatio };
    });
  expect(await state()).toEqual({ layoutMode: "console", ratio: 0.6 });
  // Full screen: main gives way and the slot fills the column.
  await expect(page.getByTestId("workbench-viewer-region")).toBeHidden();
  await expect(section(page)).toBeVisible();
  await expect.poll(() => height(page, "terminal-section")).toBeGreaterThan(950 - 140);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+Shift+Backslash");
  await expect(page.getByTestId("workbench-viewer-region")).toBeVisible();
  expect(await state()).toEqual({ layoutMode: "shared", ratio: 0.6 });
  // At the saved size.
  await expect.poll(() => height(page, "terminal-section")).toBeGreaterThan(SLOT_FLOOR + 100);
});

test("the bar's + opens a new workspace in the slot, focused @p1", async ({ page }) => {
  await openSlot(page);
  const active = () =>
    page.evaluate(
      (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team] ?? null,
      TEAM_KEY,
    );
  const before = await active();
  await bar(page).getByTestId("strip-new-workspace").click();
  await expect.poll(active).toMatch(/^ws:/);
  expect(await active()).not.toBe(before);
  const id = (await active())!;
  // The Workspaces list shows it, open.
  await expect(
    page
      .getByTestId("workspaces-list")
      .locator("visible=true")
      .locator(`[data-workspace-row="${id}"]`),
  ).toHaveAttribute("data-state", "open");
  // It shows in the place's tile host, the only one, and focus is in the new workspace's tile.
  expect(await hostPlaces(page)).toEqual([await hostPlace(page)]);
  await expect
    .poll(() =>
      page.evaluate(
        (ws) => document.activeElement?.closest(`[data-tile-body="${ws}"]`) != null,
        id,
      ),
    )
    .toBe(true);
  const box = await (await place(page)).boundingBox();
  const tile = await page.locator(`[data-tile-body="${id}"]`).boundingBox();
  expect(box && tile && tile.y >= box.y - 1 && tile.y + tile.height <= box.y + box.height + 1).toBe(
    true,
  );
});
