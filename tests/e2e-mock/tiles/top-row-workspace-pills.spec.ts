// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * Main's workspace pills in the window's top row (`tilesMainWorkspace`, with tiles and the bottom
 * slot on): they sit in the title bar's row, right of the nav column, as the "Workspaces" tab list
 * on the nav switch's track, and the strip row is gone. They fold into "+N ⌄" from what fits,
 * last first, the active one never folding and truncating to 72px; "+N" lists what folded in tab
 * order. Empty space in the row drags the window as the title bar does; a pill does not. The
 * workspace header row is gone too, its height the content's: the active pill names the
 * workspace, and its room's Party chat still opens, from ⌥⌘G.
 */

// The agents world's team, with four open workspaces.
const TEAM_KEY = "acme/widgets:default";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

async function openPills(page: Page, width = 1600) {
  await page.setViewportSize({ width, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await expect(pills(page)).toBeVisible();
}

const titleBar = (page: Page) => page.getByTestId("title-bar");
const pills = (page: Page) => titleBar(page).getByRole("tablist", { name: "Workspaces" });
const tabs = (page: Page) => pills(page).getByRole("tab");
const group = (page: Page) => page.getByTestId("top-row-workspace-group");
const more = (page: Page) => titleBar(page).locator("[data-strip-item='more']");
const mainFrame = (page: Page) => page.locator("[data-workspace-slot='main']");
const teamNav = (page: Page) => page.locator("[data-team-view] [aria-label='Team']:visible");

/** Opens `count` more scratch workspaces in the team, after the ones already open. */
const openScratches = (page: Page, count: number) =>
  page.evaluate(
    ([teamKey, count]) => {
      const store = window.__stores!.useViewerStore;
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            ...Array.from({ length: count }, (_, i) => ({
              id: `generic:/mock/scratch/s${i + 1}`,
              kind: "generic",
              name: `scratch-${i + 1}`,
              cwd: `/mock/scratch/s${i + 1}`,
              status: "ready",
            })),
          ] as never,
        },
      }));
    },
    [TEAM_KEY, count] as const,
  );

/** The ids the strip lists, in tab order, and those drawn as tabs. */
const order = (page: Page) =>
  page.evaluate(
    (teamKey) =>
      (window.__stores!.useViewerStore.getState().workspaces[teamKey] ?? []).map((w) => w.id),
    TEAM_KEY,
  );
const drawn = (page: Page) =>
  tabs(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-strip-chip")));
const activeId = (page: Page) =>
  page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] ?? null,
    TEAM_KEY,
  );

const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!;

/** Records the window's drag calls from now on into `window.__dragIpc`. */
const watchDrags = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __dragIpc: string[];
    };
    w.__dragIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      if (cmd.includes("start_dragging")) w.__dragIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });
const drags = (page: Page) =>
  page.evaluate(() => (window as unknown as { __dragIpc: string[] }).__dragIpc.length);

const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
  violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);

test("main's pills sit in the title row right of the nav, on the nav switch's track, with no strip row @p0", async ({
  page,
}) => {
  await openPills(page);
  // Every open workspace is a tab of the one "Workspaces" list, the shown one selected.
  await expect(tabs(page)).toHaveCount((await order(page)).length);
  await expect(pills(page).locator("[role='tab'][aria-selected='true']")).toHaveCount(1);
  expect(await pills(page).locator("[aria-selected='true']").getAttribute("data-strip-chip")).toBe(
    await activeId(page),
  );

  // In the row with the window controls and the repo, starting where the nav column ends.
  const bar = await box(titleBar(page));
  const list = await box(pills(page));
  const nav = await box(teamNav(page));
  const navCell = await box(page.getByTestId("title-bar-nav-cell"));
  expect(list.y).toBeGreaterThanOrEqual(bar.y);
  expect(list.y + list.height).toBeLessThanOrEqual(bar.y + bar.height);
  expect(Math.abs(navCell.y - list.y)).toBeLessThan(bar.height);
  // The cell ends where main begins, past the nav's 1px edge.
  expect(Math.abs(navCell.x + navCell.width - (nav.x + nav.width))).toBeLessThanOrEqual(1.5);
  expect(list.x).toBeGreaterThanOrEqual(nav.x + nav.width);

  // The strip row is gone: nothing of it in main, and main starts under the title bar.
  await expect(page.getByTestId("open-work-strip")).toHaveCount(1);
  await expect(mainFrame(page).getByTestId("open-work-strip")).toHaveCount(0);
  expect((await box(mainFrame(page))).y).toBeCloseTo(bar.y + bar.height, 0);

  // Exactly the nav switch's track and active segment.
  const look = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          background: s.backgroundColor,
          radius: s.borderRadius,
          padding: s.padding,
          shadow: s.boxShadow,
          weight: s.fontWeight,
          height: s.height,
        };
      });
  const track = await look("[data-testid='top-row-workspace-group']");
  const navTrack = await look("[data-testid='left-nav-toggle']:visible");
  expect({ ...track, height: "" }).toEqual({ ...navTrack, height: "" });
  const on = await look("[data-testid='title-bar'] [role='tab'][aria-selected='true']");
  const navOn = await look("[data-testid='left-nav-toggle']:visible [aria-checked='true']");
  expect({ shadow: on.shadow, weight: on.weight, height: on.height }).toEqual({
    shadow: navOn.shadow,
    weight: navOn.weight,
    height: navOn.height,
  });
  // Its fill is the same token, read on each one's own surface (the nav's sidebar sets its own).
  const fills = await page.evaluate(() => {
    const classes = (sel: string) =>
      [...(document.querySelector(sel)?.classList ?? [])].filter((c) => c.startsWith("bg-"));
    return {
      on: classes("[data-testid='title-bar'] [role='tab'][aria-selected='true']"),
      nav: classes("[data-testid='left-nav-toggle'] [aria-checked='true']"),
    };
  });
  expect(fills.on).toEqual(fills.nav);
  // Text only: a pill draws no icon unless it carries a needs-you mark.
  const icons = await tabs(page).evaluateAll((els) =>
    els
      .filter((el) => !(el.getAttribute("aria-label") ?? "").includes("needs you"))
      .map((el) => el.querySelectorAll("svg").length),
  );
  expect(icons.every((n) => n === 0)).toBe(true);

  const results = await new AxeBuilder({ page }).include("[data-testid='title-bar']").analyze();
  expect(listed(results.violations)).toEqual([]);
});

test("pills fold into +N from what fits, last first; the active one never folds and + never clips @p0", async ({
  page,
}) => {
  await openPills(page);
  await openScratches(page, 5);
  const all = await order(page);
  await expect(tabs(page)).toHaveCount(all.length);
  const plus = page.getByTestId("strip-new-workspace");
  const plusWidth = (await box(plus)).width;
  // Each pill's name as it draws, while all of them show.
  const names = new Map(
    await tabs(page).evaluateAll((els) =>
      els.map(
        (el) =>
          [
            el.getAttribute("data-strip-chip") ?? "",
            el.parentElement?.getAttribute("data-strip-label") ?? "",
          ] as const,
      ),
    ),
  );

  // Narrower: the last pills fold into "+N ⌄", outlined at rest; the rest keep tab order.
  await page.setViewportSize({ width: 860, height: 950 });
  await expect(more(page)).toBeVisible();
  const shown = await drawn(page);
  expect(shown.length).toBeLessThan(all.length);
  expect(shown).toEqual(all.slice(0, shown.length));
  await expect(more(page)).toHaveText(`+${all.length - shown.length}`);
  await expect(more(page).locator("svg")).toHaveCount(1);
  expect(await more(page).evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
  // "+N" is the track's last segment; no pill clips, and the + keeps its whole width.
  const track = await box(group(page));
  const fold = await box(more(page));
  expect(fold.x + fold.width).toBeLessThanOrEqual(track.x + track.width + 0.5);
  for (const tab of await tabs(page).all()) {
    const b = await box(tab);
    expect(b.x + b.width).toBeLessThanOrEqual(fold.x + 0.5);
    expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  const plusBox = await box(plus);
  expect(plusBox.width).toBeCloseTo(plusWidth, 0);
  expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(
    (await box(page.getByTestId("title-bar-workspaces"))).x +
      (await box(page.getByTestId("title-bar-workspaces"))).width,
  );

  // Measured, not counted: a little wider shows more.
  await page.setViewportSize({ width: 1040, height: 950 });
  await expect.poll(async () => (await drawn(page)).length).toBeGreaterThan(shown.length);

  // "+N" lists the folded ones in tab order; a pick shows it, and the active pill never folds.
  await page.setViewportSize({ width: 860, height: 950 });
  await expect.poll(async () => (await drawn(page)).length).toBe(shown.length);
  const folded = all.filter((id) => !shown.includes(id));
  await more(page).click();
  const rows = page.getByRole("menuitem");
  await expect(rows).toHaveCount(folded.length);
  expect((await rows.allTextContents()).map((t) => t.trim())).toEqual(
    folded.map((id) => names.get(id)),
  );
  await rows.last().click();
  await expect.poll(() => activeId(page)).toBe(folded.at(-1));
  await expect(pills(page).locator(`[data-strip-chip='${folded.at(-1)}']`)).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // With no room beside it, the active pill alone stays, truncated no narrower than 72px.
  await page.setViewportSize({ width: 560, height: 950 });
  await expect(tabs(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveAttribute("data-strip-chip", folded.at(-1)!);
  expect((await box(tabs(page))).width).toBeGreaterThanOrEqual(71.5);
});

test("empty space in the top row drags the window as the title bar does; a pill does not @p0", async ({
  page,
}) => {
  await openPills(page);
  await watchDrags(page);
  const bar = await box(titleBar(page));
  const y = bar.y + bar.height / 2;

  // The title bar's own empty space, in the nav cell past the repo.
  const navCell = await box(page.getByTestId("title-bar-nav-cell"));
  await page.mouse.dblclick(navCell.x + navCell.width - 6, y);
  const titleBarDrags = await drags(page);
  expect(titleBarDrags).toBeGreaterThan(0);

  // The space after the pills, in their cell: the same.
  const plus = await box(page.getByTestId("strip-new-workspace"));
  await page.mouse.dblclick(plus.x + plus.width + 24, y);
  expect(await drags(page)).toBe(titleBarDrags * 2);

  // A pill takes the press for itself.
  await tabs(page).first().dispatchEvent("mousedown", { button: 0 });
  await tabs(page).first().click();
  expect(await drags(page)).toBe(titleBarDrags * 2);
});

test("the workspace header row is gone, its height the tiles', and ⌥⌘G still opens the room's Party chat @p0", async ({
  page,
}) => {
  await openPills(page);
  // The active pill names the workspace; no row repeats it above the tiles.
  await expect(page.getByTestId("workspace-header")).toHaveCount(0);
  await expect(mainFrame(page).locator("[data-workspace-header-row]")).toHaveCount(0);
  const frame = await box(mainFrame(page));
  const tiles = await box(mainFrame(page).locator("[data-tile-host]").first());
  expect(tiles.y).toBeCloseTo(frame.y, 0);

  // Someone in the active workspace's room, as the session binding reads its tab's workspace.
  const room = await page.evaluate(async (teamKey) => {
    const s = window.__stores!.useViewerStore.getState();
    const ws = s.workspaces[teamKey]!.find((w) => w.id === s.activeWorkspace[teamKey])!;
    const { chatIdForWorkspace } = (await import(
      "/src/features/workspace-chat/lib/workspace-chat-id.ts" as string
    )) as typeof import("@/features/workspace-chat/lib/workspace-chat-id");
    const { useInboxSessionsStore } = (await import(
      "/src/features/inbox/hooks/use-inbox-sessions.ts" as string
    )) as typeof import("@/features/inbox/hooks/use-inbox-sessions");
    const room = chatIdForWorkspace(ws)!;
    const [first, ...rest] = useInboxSessionsStore.getState().sessions;
    useInboxSessionsStore.setState({
      sessions: [{ ...first!, story: undefined, chatWorkspaceId: room }, ...rest],
    });
    return room;
  }, TEAM_KEY);
  await page.locator("[data-tile-tab]:visible").getByRole("tab").first().focus();
  await page.keyboard.press("ControlOrMeta+Alt+KeyG");
  const partyTab = page.locator(`[data-tile-tab="party:${room}"]:visible`);
  await expect(partyTab).toHaveCount(1);
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  // Nothing took the header's place.
  await expect(page.getByTestId("workspace-header")).toHaveCount(0);
});
