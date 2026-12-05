// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * The right slot (`tilesRightSlot` on): beside main in the upper row, with the bottom under both.
 * Unbound it starts on its reopen edge; showing it opens it at its kept width, its empty row led by
 * ▾ ("Pick a workspace"); a pick from it shows that workspace there, through the same tile host as main, ▾ leading its tab row. A pick in one slot, and
 * ⌘J hiding right to its edge and back, leave the other's terminals mounted and running. F6 walks
 * main, right (its ▾ first), then bottom; with focus in right, Arrange explains itself. A
 * dragged width survives a relaunch, and a narrow window then a wide one leaves it as it was.
 * Right passes axe unbound, with its picker open and bound. Opened over main, the bottom stops at
 * right's left edge, so right's ▾ keeps its clicks.
 */

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => localStorage.setItem("mock.tilesRightSlot", "on"));
});

const TEAM_KEY = "acme/widgets:default";

const column = (page: Page) => page.getByTestId("right-slot-column");
const label = (page: Page) => column(page).getByRole("button", { name: /^Right pane: / });
const expand = (page: Page) => page.getByRole("button", { name: /^Expand right area/ });
const width = async (page: Page) => (await column(page).boundingBox())?.width ?? 0;

/** Launches with right on its reopen edge, nothing bound. `persist` keeps the app state the window
 *  saves for the next launch, as a relaunch reads it. */
async function launch(page: Page, persist = false) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?agents=team&tiles=on${persist ? "&persist=session" : ""}`);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
}

/** Launches, then shows right from its edge, its empty row led by ▾. */
async function open(page: Page, persist = false) {
  await launch(page, persist);
  await expect(column(page)).toBeHidden();
  await expand(page).click();
  await expect(label(page)).toBeVisible();
}

const STORE = "/src/shared/stores/viewer-store.ts";

/** The right area's bound workspace scope, or null. */
const rightBound = (page: Page) =>
  page.evaluate(async (module) => {
    const { useSlotAreas } = await import(/* @vite-ignore */ module);
    return (useSlotAreas.getState().bindings.right as string | undefined) ?? null;
  }, "/src/features/shell/slots/slot-areas.ts");

/** Every open workspace's terminal sessions, shown and hidden, by workspace. */
const sessions = (page: Page) =>
  page.evaluate(
    async ([store, teamKey]) => {
      const { selectWorkspaceTabs, selectHiddenTerminalTabs } = await import(
        /* @vite-ignore */ store
      );
      const s = window.__stores!.useViewerStore.getState();
      return Object.fromEntries(
        (s.workspaces[teamKey] ?? []).map((ws: { id: string }) => [
          ws.id,
          [
            ...selectWorkspaceTabs(s, teamKey, ws.id),
            ...selectHiddenTerminalTabs(s, teamKey, ws.id),
          ].map((tab: { sessionId: string }) => tab.sessionId),
        ]),
      );
    },
    [STORE, TEAM_KEY] as const,
  );

/** The backend calls that start or end a session or its process. */
const SESSION_CALLS = /^(terminal_|kill_session|end_unowned_terminal_session|spawn)/;

/** Records every backend call from now on into `window.__rightIpc`. */
const watchIpc = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __rightIpc: string[];
    };
    w.__rightIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      w.__rightIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });
const sessionCalls = (page: Page) =>
  page.evaluate(
    (calls) =>
      (window as unknown as { __rightIpc: string[] }).__rightIpc.filter((cmd) =>
        new RegExp(calls).test(cmd),
      ),
    SESSION_CALLS.source,
  );

/** Holds every terminal display drawn now, to check later that none was remounted. */
const holdDisplays = (page: Page, under: string) =>
  page.evaluate((under) => {
    const held = [...document.querySelectorAll(`${under} .xterm`)];
    (window as unknown as { __held: Element[] }).__held = held;
    return held.length;
  }, under);
/** How many held displays are still the ones in the page. */
const stillHeld = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __held: Element[] }).__held.filter((el) => el.isConnected).length,
  );

/** The right tile's + opens the New tab menu; its Terminal row opens a terminal there. */
async function newTerminal(page: Page) {
  await column(page).getByRole("button", { name: "New tab", exact: true }).click();
  await page.locator('[data-new-tab-row="Terminal"]').click();
}

/** Picks the first workspace the picker offers (the bottom's own is offered disabled). */
async function pickFirst(page: Page) {
  await label(page).click();
  const option = page
    .getByRole("listbox")
    .locator("[role=option]:not([aria-disabled=true])")
    .first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(label(page)).toHaveAccessibleName(/Change workspace$/);
}

test("unbound, right starts on its reopen edge; showing it opens its width, ▾ heading its empty row, and a pick shows the workspace there @p0", async ({
  page,
}) => {
  await launch(page);
  await expect(expand(page)).toBeVisible();
  await expect(page.locator("[data-slot-label]")).toHaveCount(0);
  await expand(page).click();
  await expect(expand(page)).toHaveCount(0);
  await expect(label(page)).toHaveAccessibleName("Right pane: no workspace. Pick a workspace");
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const before = await width(page);
  await expect(page.getByTestId("right-slot-edge")).toBeVisible();

  await pickFirst(page);
  await expect.poll(async () => Math.abs((await width(page)) - before)).toBeLessThan(1);
  await expect(column(page).locator("[data-tile-host]").first()).toBeVisible();
});

test("opened over main, the bottom stops at right's left edge, and right takes its clicks @p0", async ({
  page,
}) => {
  await open(page);
  const bottom = page.getByTestId("terminal-section");
  await expect(bottom).toHaveAttribute("data-panel-mode", "push");
  await page.getByRole("separator", { name: "Resize bottom" }).click({ button: "right" });
  await page
    .getByTestId("panel-mode-menu-bottom")
    .getByRole("menuitemradio", { name: "Opens over main" })
    .click();
  await expect(bottom).toHaveAttribute("data-panel-mode", "over");
  const right = (await column(page).boundingBox())!;
  await expect
    .poll(async () => {
      const box = (await bottom.boundingBox())!;
      return Math.round(box.x + box.width);
    })
    .toBeLessThanOrEqual(Math.round(right.x));
  // Unbound, then bound at its width.
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const bound = (await column(page).boundingBox())!;
  await expect
    .poll(async () => {
      const box = (await bottom.boundingBox())!;
      return Math.round(box.x + box.width);
    })
    .toBeLessThanOrEqual(Math.round(bound.x));
});

test("in right, + opens a terminal; main's tree is unchanged @p0", async ({ page }) => {
  await open(page);
  await pickFirst(page);
  const main = () =>
    page.evaluate(() =>
      JSON.stringify(window.__stores!.useViewerStore.getState().foregroundLayout),
    );
  const mainBefore = await main();

  // The workspace's tile: its + opens a terminal in it, as main's does.
  await newTerminal(page);
  await expect(column(page).getByRole("tab", { name: /Terminal/ })).toBeVisible();
  expect(await main()).toBe(mainBefore);
});

test("⌘J hides right to its edge and brings it back at the same width @p0", async ({ page }) => {
  await open(page);
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const before = await width(page);

  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Meta+j");
  await expect(column(page)).toBeHidden();
  await expect(expand(page)).toBeVisible();
  // Hidden, only the reopen edge draws: no ▾, name or label.
  await expect(label(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /^Right pane:/ })).toBeHidden();
  await expect(page.locator("[data-slot-label]")).toHaveCount(0);

  await page.keyboard.press("Meta+j");
  await expect(column(page)).toBeVisible();
  await expect(label(page)).toBeVisible();
  await expect.poll(() => width(page)).toBe(before);
});

test("a narrow window, then a wide one, leaves right's width as it was @p1", async ({ page }) => {
  await open(page);
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const before = await width(page);
  const ratio = await page.evaluate(
    () => window.__stores!.useViewerStore.getState().rightPaneRatio,
  );

  await page.setViewportSize({ width: 900, height: 950 });
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  await page.setViewportSize({ width: 1600, height: 950 });
  await expect.poll(() => width(page)).toBe(before);
  expect(await page.evaluate(() => window.__stores!.useViewerStore.getState().rightPaneRatio)).toBe(
    ratio,
  );
});

test("right passes axe unbound, with its picker open, and bound @p1", async ({ page }) => {
  await open(page);
  const scan = async (selector: string) => {
    const axe = await new AxeBuilder({ page })
      .include(selector)
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    return axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`);
  };
  expect(await scan("[data-testid=right-slot-column]")).toEqual([]);
  await label(page).click();
  const picker = page.locator("[data-area-switcher-picker=right]");
  await expect(picker).toBeVisible();
  // Mid-fade it reads as low contrast: scan once its fade-in is done.
  await picker.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished));
  });
  expect(await scan("[data-area-switcher-picker=right]")).toEqual([]);
  await page.keyboard.press("Escape");
  await pickFirst(page);
  expect(await scan("[data-testid=right-slot-column]")).toEqual([]);
});

test("a pick in either slot, and ⌘J hiding right and back, leave the other's terminals as they were @p0", async ({
  page,
}) => {
  await open(page);
  // Bottom's terminals, drawn (in the shared tile layer) and running, before right shows
  // anything: every display then.
  await expect(page.locator(".xterm").first()).toBeVisible();
  const before = await sessions(page);
  const held = await holdDisplays(page, "body");
  expect(held).toBeGreaterThan(0);
  await watchIpc(page);

  await pickFirst(page);
  const bound = await rightBound(page);
  expect(bound).not.toBeNull();
  expect(await stillHeld(page)).toBe(held);

  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Meta+j");
  await expect(column(page)).toBeHidden();
  expect(await stillHeld(page)).toBe(held);
  expect(await rightBound(page)).toBe(bound);
  await page.keyboard.press("Meta+j");
  await expect(column(page)).toBeVisible();
  expect(await stillHeld(page)).toBe(held);
  expect(await rightBound(page)).toBe(bound);
  expect(await sessions(page)).toEqual(before);
  expect(await sessionCalls(page)).toEqual([]);

  // The reverse: right's terminal, then a pick in bottom.
  await newTerminal(page);
  await expect(column(page).locator(".xterm").first()).toBeVisible();
  const rightHeld = await holdDisplays(page, "[data-testid='right-slot-column']");
  const withRight = await sessions(page);
  await watchIpc(page);
  const shownBottom = await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] ?? null,
    TEAM_KEY,
  );
  const other = page
    .getByRole("navigation", { name: "Open work" })
    .locator(`[data-strip-chip]:not([data-strip-chip="${shownBottom}"])`)
    .first();
  await expect(other).toBeVisible();
  await other.click();
  expect(await stillHeld(page)).toBe(rightHeld);
  expect(await rightBound(page)).toBe(bound);
  expect(await sessions(page)).toEqual(withRight);
  expect(await sessionCalls(page)).toEqual([]);
});

/** Where focus is: right, bottom, main (its tiles, the team view, its dividers), or elsewhere. */
const focusedArea = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "none";
    if (active.closest("[data-testid='right-slot-column']")) return "right";
    if (active.closest("[data-testid='terminal-section']")) return "bottom";
    if (active.closest("[data-testid='workbench-viewer-region'], [data-tile-body-layer]"))
      return "main";
    return "elsewhere";
  });

test("F6 walks main, right at its ▾, then bottom; ⇧F6 back; Arrange in right explains itself @p0", async ({
  page,
}) => {
  await open(page);
  await pickFirst(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const walk = async (key: string, times: number) => {
    const seen: string[] = [];
    for (let i = 0; i < times; i++) {
      await page.keyboard.press(key);
      const area = await focusedArea(page);
      if (area === "right") await expect(label(page)).toBeFocused();
      if (seen.at(-1) !== area) seen.push(area);
    }
    return seen;
  };
  // One full turn and a bit, each area's stops run together.
  const forward = await walk("F6", 12);
  const at = forward.indexOf("right");
  expect(at).toBeGreaterThan(0);
  expect(forward.slice(at - 1, at + 2)).toEqual(["main", "right", "bottom"]);
  const back = await walk("Shift+F6", 12);
  const from = back.indexOf("right");
  expect(from).toBeGreaterThan(0);
  expect(back.slice(from - 1, from + 2)).toEqual(["bottom", "right", "main"]);

  // With focus in right, Arrange tells why it does nothing and leaves main's tree as it was.
  for (let i = 0; i < 12 && (await focusedArea(page)) !== "right"; i++)
    await page.keyboard.press("F6");
  await expect(label(page)).toBeFocused();
  const tree = () =>
    page.evaluate(() =>
      JSON.stringify(window.__stores!.useViewerStore.getState().foregroundLayout),
    );
  const before = await tree();
  await page.keyboard.press("Meta+Shift+L");
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: /don't reach the right slot yet/ }),
  ).toBeVisible();
  expect(await tree()).toBe(before);
});

test("a dragged width survives a relaunch @p0", async ({ page }) => {
  await open(page, true);
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const edge = page.getByTestId("right-slot-edge");
  const box = (await edge.boundingBox())!;
  const ratio = () =>
    page.evaluate(() => window.__stores!.useViewerStore.getState().rightPaneRatio);
  const ratioBefore = await ratio();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(ratio).not.toBe(ratioBefore);
  const dragged = await ratio();
  const draggedWidth = await width(page);

  // Let the save land, then relaunch reading it.
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(ratio).toBe(dragged);
  if ((await rightBound(page)) === null) await pickFirst(page);
  await expect.poll(() => width(page)).toBe(draggedWidth);
});

const MODULE = "/src/shared/stores/panel-behaviour.ts";
/** Sets the right panel's mode, as its Settings row, menu and ⌘K do. */
const setRightMode = (page: Page, mode: "push" | "over") =>
  page.evaluate(
    async ([module, mode]) => {
      const { setPanelMode } = await import(/* @vite-ignore */ module);
      setPanelMode("right", mode);
    },
    [MODULE, mode] as const,
  );
const mainWidth = async (page: Page) =>
  (await page.getByTestId("workbench-viewer-region").boundingBox())?.width ?? 0;

test("pushing, right narrows main; over main, main keeps its width and right covers its edge @p0", async ({
  page,
}) => {
  await launch(page);
  const rest = await mainWidth(page);
  await expand(page).click();
  await expect(label(page)).toBeVisible();
  await setRightMode(page, "push");
  await pickFirst(page);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  const pushed = await mainWidth(page);
  expect(pushed).toBeLessThan(rest - 200);

  await setRightMode(page, "over");
  await expect.poll(() => mainWidth(page)).toBeGreaterThan(pushed + 200);
  const main = (await page.getByTestId("workbench-viewer-region").boundingBox())!;
  const right = (await column(page).boundingBox())!;
  // Drawn over main's right edge, not beside it.
  expect(right.x).toBeLessThan(main.x + main.width);
  await expect(column(page).locator("[data-tile-host]").first()).toBeVisible();
});

test("the edge's menu sets the mode and fills the window with right; its bar gives it back @p0", async ({
  page,
}) => {
  await open(page);
  await pickFirst(page);
  const edge = page.getByTestId("right-slot-edge");
  await edge.click({ button: "right" });
  await page.getByRole("menuitemradio", { name: /Opens over main/ }).click();
  await expect.poll(() => mainWidth(page)).toBeGreaterThan(1200);

  await edge.click({ button: "right" });
  await page.getByRole("menuitem", { name: /Full screen/ }).click();
  const full = page.getByTestId("right-slot-fullscreen");
  await expect(full).toHaveAttribute("data-fullscreen", "true");
  const box = (await full.boundingBox())!;
  expect(box.width).toBeGreaterThan(1500);
  await expect(column(page).locator("[data-tile-host]").first()).toBeVisible();

  await full.getByRole("button", { name: /Back to right area/ }).click();
  await expect(full).toHaveAttribute("data-fullscreen", "false");
  await expect.poll(() => width(page)).toBeLessThan(1000);
});
