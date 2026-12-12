// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, holdLayout, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import {
  TEAM_KEY,
  cellTabs,
  docKey,
  docPath,
  longMarkdown,
  serveFiles,
} from "./fixtures/file-tiles";

/**
 * Main's content area as the workspace slot (`tilesMainWorkspace`, with tiles and the bottom
 * slot on): main is the primary area, its tiles and bar beside the left nav; the bottom,
 * bound to nothing, keeps its split and offers the window's other workspaces; a file open lands as a
 * tile in main with no viewer tab, and main's frame is the same node across a workspace and a team
 * switch.
 */

const GUIDE = "guide.md";
// The mock's second team, with more than one workspace.
const ORG = "abacus/labs";
const TEAM = "riverside";
const RIVERSIDE = `${ORG}:${TEAM}`;
/** The bottom slot's floor (`SLOT_FLOOR_PX`). */
const SLOT_FLOOR = 160;

// Every test here runs with both slot settings on, whatever project runs it, and starts on the
// team, not on the Foreman's landing.
test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

async function openMain(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
}

const mainFrame = (page: Page) => page.locator("[data-workspace-slot='main']");
const viewerTabs = (page: Page) =>
  page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().openTabs[teamKey] ?? [],
    TEAM_KEY,
  );

test("main holds the tiles beside the nav, its bar in the title row, and the empty bottom offers its picker under its line @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openMain(page);
  // The one tile host is main's, the window's `main` landmark.
  await expect(page.locator("[data-tile-host-mount]")).toHaveCount(1);
  await expect(mainFrame(page).locator("[data-tile-host-mount]")).toBeVisible();
  await expect(mainFrame(page).getByRole("main")).toBeVisible();
  // No app-wide top bar: main's bar is its own, at its foot; with no workspace open, the
  // foreground's empty state fills main.
  await expect(page.getByTestId("title-bar")).toHaveCount(0);
  await expect(mainFrame(page).getByTestId("workspace-bar-chrome")).toBeVisible();
  await expect(mainFrame(page).getByText("No workspace open").locator("visible=true")).toHaveCount(
    1,
  );
  // The bottom keeps its split, with no Agents column; under its ▾ row, the one CLI host holds
  // its empty state, which says what it can show.
  await expect(
    page.getByRole("button", { name: "Bottom pane: no workspace. Pick a workspace" }),
  ).toBeVisible();
  const section = page.getByTestId("terminal-section");
  await expect
    .poll(async () => (await section.boundingBox())?.height)
    .toBeGreaterThan(SLOT_FLOOR + 40);
  await expect(section.getByTestId("agents-dock")).toHaveCount(0);
  await expect(page.locator("[data-xterm-host]")).toHaveCount(1);
  await expect(page.locator("[data-xterm-host]").locator("[data-slot-area-empty]")).toBeVisible();
  // The nav stays on main's left; no team viewer draws.
  await expect(page.locator("[data-viewer-content]")).toHaveCount(0);
});

test("a file open lands as a tile in main, never as a viewer tab @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await openMain(page);
  await serveFiles(page, { [GUIDE]: longMarkdown("Guide", "lanterns", 10) });
  // The viewer's open, the sink every nav, palette and link open calls.
  await page.evaluate(
    ([teamKey, path]) => window.__stores!.useViewerStore.getState().openFile(teamKey, "", path),
    [TEAM_KEY, docPath(GUIDE)] as const,
  );
  await expect
    .poll(async () => Object.values(await cellTabs(page)).flat())
    .toContain(docKey(GUIDE));
  expect((await viewerTabs(page)).map((tab: { path: string }) => tab.path)).not.toContain(
    docPath(GUIDE),
  );
  // And the title bar draws no viewer tabs to show it in.
  await expect(page.getByTestId("title-bar-middle").getByRole("tab")).toHaveCount(0);
});

test("Settings (through its shortcuts row) and Agents from the palette open as tabs of the file area @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openMain(page);
  for (const [query, option, key] of [
    ["View keyboard shortcuts", /^View keyboard shortcuts/, "page:settings"],
    ["Agents", /^Agents\b/, "page:agents"],
  ] as const) {
    await page.evaluate(() => window.__stores!.useUiStore.setState({ commandPaletteOpen: true }));
    // Typed first, as a person does: unfiltered, the action rows sit past the list's visible cap.
    await page.getByRole("combobox", { name: /run an action/ }).fill(query);
    await page.getByRole("option", { name: option }).first().click();
    // The page's key, with any argument (Settings opens on its Shortcuts section).
    const opened = async () =>
      (
        await page.evaluate(() => [...window.__stores!.useViewerStore.getState().fileArea.tabs])
      ).find((k) => k === key || k.startsWith(`${key}/`));
    await expect.poll(opened).toBeTruthy();
    await expect(page.locator(`[data-tile-body="${await opened()}"]`).first()).toBeVisible();
  }
  expect(
    (await viewerTabs(page))
      .map((tab: { path: string }) => tab.path)
      .filter((path: string) => path.startsWith("virtual://")),
  ).toEqual([]);
});

// The agents world's team, whose content workspace runs a shell.
const AGENTS_TEAM = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SHELL = "demo-shell";

/** Where keyboard focus is: in main's tiles, or elsewhere. */
const focusInMainTiles = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest('[data-tile-area="main"]') != null);

test("in main, a terminal's tile takes the terminal keys, and ⌘` from outside them lands in main's tiles @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(AGENTS_TEAM);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await holdLayout(page, AGENTS_TEAM);
  // The shell moved into a tile beside its workspace's, as a Move to ▸ does.
  const opened = await page.evaluate(
    async ([module, teamKey, tabId, beside]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ module);
      return openTerminalInTile(
        teamKey,
        { kind: "shell", tabId },
        { beside, axis: "row", side: "after" },
        null,
      ) as { status: string };
    },
    ["/src/features/viewer/lib/tile-terminals.ts", AGENTS_TEAM, SHELL, CONTENT_WS] as const,
  );
  expect(opened.status).toBe("opened");
  const tile = page.locator(`[data-tile-area="main"] [data-tile-body="${SHELL}"]`);
  // At its top: clear of the bottom even when it opens over main's lower part.
  await tile.locator(".xterm").click({ position: { x: 20, y: 10 } });
  await expect.poll(() => focusInMainTiles(page)).toBe(true);

  // Find from the tile's terminal opens that terminal's find, as in the CLI's host: ⌘F on a Mac,
  // ⌃⇧F elsewhere (⌃F is the shell's).
  const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
  await page.keyboard.press(mac ? "Meta+f" : "Control+Shift+f");
  await expect(tile.getByTestId("terminal-find-bar")).toBeVisible();
  await page.keyboard.press("Escape");

  // ⌘` from outside the tiles moves focus back into main's.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect.poll(() => focusInMainTiles(page)).toBe(false);
  await page.keyboard.press("ControlOrMeta+Backquote");
  await expect.poll(() => focusInMainTiles(page)).toBe(true);
});

test("main's frame is the same node across a workspace switch and a team switch @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).not.toMatch(/undefined|null/);
  const first = await activeTeamKey(page);
  expect(first).not.toBe(RIVERSIDE);
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [ORG, TEAM] as const,
  );
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(RIVERSIDE);
  await expect(mainFrame(page)).toBeVisible();
  await mainFrame(page).evaluate((el) => el.setAttribute("data-probe", "kept"));

  // Another of the team's workspaces.
  const other = await page.evaluate((teamKey) => {
    const s = window.__stores!.useViewerStore.getState();
    const ids = (s.workspaces[teamKey] ?? []).map((w: { id: string }) => w.id);
    return ids.find((id: string) => id !== s.activeWorkspace[teamKey]) ?? null;
  }, RIVERSIDE);
  expect(other).not.toBeNull();
  await page.evaluate(
    ([teamKey, id]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, id),
    [RIVERSIDE, other!] as const,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
        RIVERSIDE,
      ),
    )
    .toBe(other);
  await expect(mainFrame(page)).toHaveAttribute("data-probe", "kept");

  // Back to the team the window started on.
  const at = first.lastIndexOf(":");
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [first.slice(0, at), first.slice(at + 1)] as const,
  );
  await expect.poll(() => activeTeamKey(page)).toBe(first);
  await expect(mainFrame(page)).toHaveAttribute("data-probe", "kept");
});

/** Main's slot on, on a team with workspaces open: one that main isn't showing, and where it is. */
async function openRiverside(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).not.toMatch(/undefined|null/);
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [ORG, TEAM] as const,
  );
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(RIVERSIDE);
  const w = await page.evaluate((teamKey) => {
    const s = window.__stores!.useViewerStore.getState();
    const id = (s.workspaces[teamKey] ?? [])
      .map((ws: { id: string }) => ws.id)
      .find((id: string) => id !== s.activeWorkspace[teamKey]);
    return id ?? null;
  }, RIVERSIDE);
  expect(w).not.toBeNull();
  await expect.poll(() => page.evaluate(() => window.__slotAreas !== undefined)).toBe(true);
  const areaOf = () =>
    page.evaluate(([teamKey, id]) => window.__slotAreas!.areaOfWorkspace(teamKey, id), [
      RIVERSIDE,
      w!,
    ] as const);
  return { w: w!, areaOf };
}

test("the empty bottom's picker shows a workspace main isn't showing there @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { areaOf } = await openRiverside(page);
  const section = page.getByTestId("terminal-section");
  await section.getByRole("button", { name: "Open workspace here" }).click();
  const picked = page.getByRole("menuitem").first();
  await expect(picked).toBeVisible();
  await picked.click();
  await expect(page.getByTestId("bottom-slot-no-workspace")).toHaveCount(0);
  await expect(page.locator("[data-tile-area='bottom'] [data-tile-host-mount]")).toBeVisible();
  // It is the one main wasn't showing, now the bottom's alone.
  await expect.poll(areaOf).toBe("bottom");
});

test("a workspace the bottom shows, opened from the Workspaces page, stays in the bottom, which takes focus @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // One of the team's workspaces that main isn't showing, bound to the bottom.
  const { w, areaOf } = await openRiverside(page);
  expect(
    await page.evaluate(
      ([teamKey, id]) => {
        const areas = window.__slotAreas!;
        return areas.sendWorkspaceToArea(areas.workspaceScopeOf(teamKey, id)!, "bottom");
      },
      [RIVERSIDE, w] as const,
    ),
  ).toBe(true);
  expect(await areaOf()).toBe("bottom");
  const bottom = page.locator("[data-tile-area='bottom']");
  await expect(bottom.locator("[data-tile-host-mount]")).toBeVisible();
  await expect(page.getByTestId("bottom-slot-no-workspace")).toHaveCount(0);

  // The Workspaces page's open keeps it in the bottom with its own tiles, never folded into one
  // tile in main, and the bottom takes focus; main keeps the workspace it showed.
  const mainShown = await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
    RIVERSIDE,
  );
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const row = page.locator(`[data-nav-pane='workspaces'] [data-workspace-row='${w}']`);
  await row.locator("button[aria-current], button:not([aria-label])").first().click();
  await expect
    .poll(() => page.evaluate(() => window.__slotAreas!.useSlotAreas.getState().focused))
    .toBe("bottom");
  expect(await areaOf()).toBe("bottom");
  await expect(bottom.locator("[data-tile-host-mount]")).toBeVisible();
  await expect(page.getByTestId("bottom-slot-no-workspace")).toHaveCount(0);
  await expect(mainFrame(page).locator("[data-tile-host-mount]")).toBeVisible();
  expect(
    await page.evaluate(
      (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
      RIVERSIDE,
    ),
  ).toBe(mainShown);
});

test("on a narrow window, main's slot keeps the right rail and never folds a bar @p1", async ({
  page,
}) => {
  // Main's slot needs the bottom's, and the right area follows the bottom slot: there is no right
  // bar to fold, only the slim rail of buttons. The bar's own specs run without the slot.
  await openMain(page);
  const tooNarrow = page.getByRole("button", { name: /window too narrow/ });
  const rail = page.getByRole("complementary", { name: "Pinned" });
  // Folded, the right area draws no rail: its edge is the way back, and it opens the rail.
  await expect(rail).toHaveCount(0);
  await page.getByRole("button", { name: /^Expand right area/ }).click();
  await expect(rail).toBeVisible();
  await page.setViewportSize({ width: 820, height: 900 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(820);
  await expect(rail).toBeVisible();
  await expect(tooNarrow).toHaveCount(0);
  // Narrower still, the rail stays and nothing says the window is too narrow for a bar.
  await page.setViewportSize({ width: 520, height: 900 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(520);
  await expect(rail).toBeVisible();
  await expect(rail.getByRole("button", { name: "Notes, open in right area" })).toBeVisible();
  await expect(tooNarrow).toHaveCount(0);
  await expect(page.locator("[data-right-bar-toggle]")).toHaveCount(0);
});
