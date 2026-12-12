// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, writeLayout } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The window's regions in the app itself, with tiles on (`?tiles=on`): the title bar is the
 * banner, the team nav a named navigation, the tiles the window's main, named for what they show,
 * the CLI workspace that holds them a named group, and the pinned edge (the window's default pins,
 * Inbox and Notes) a named complementary region, and the workspace bar an F6 stop. F6
 * visits the regions that show, in order, the pinned edge after the tiles and the bar after
 * the pinned edge, wrapping at the end, and ⇧F6 goes back; a story workspace's header
 * is the stop after the nav and before the tiles, and the tiles' dividers the stop after them,
 * where the arrows move a divider in 5% steps. Another writer's change to the layout never
 * moves focus. Two tiles, with the Foreman workspace the start landed on below them, pass axe.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";
// The team's content workspace, which runs a shell.
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const NOTES = "notes:scratch";
/** The Foreman workspace a start lands on, which stays open in the bottom slot. */
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;
const INBOX = "inbox:acme/widgets";
const STORE = "/src/shared/stores/viewer-store.ts";
const TREE = "/src/shared/tiling/mosaic-tree.ts";

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** The team's tree with `key` appended, as another writer saves it. */
const treeWith = (page: Page, key: string) =>
  page.evaluate(
    async ([store, tree, teamKey, key]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      const { appendLeaf } = await import(/* @vite-ignore */ tree);
      const root = useViewerStore.getState().foregroundLayout[teamKey]?.root ?? null;
      return appendLeaf(root, key) as SavedNode;
    },
    [STORE, TREE, TEAM_KEY, key] as const,
  );

/** The innermost region holding focus, by its role; none outside every region. */
const focusedRegion = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "none";
    if (active.closest('[role="complementary"][aria-label="Pinned"]')) return "pinned";
    if (active.closest('[data-testid="workspace-bar-chrome"]')) return "strip";
    // A story's header, or any other workspace's plain group header.
    if (active.closest('[data-testid="workspace-header"]')) return "header";
    if (active.closest("[data-tile-divider]")) return "dividers";
    // The tile bodies are drawn in the main row's layer, counted with the tiles.
    if (active.closest('[role="main"], [data-tile-body-layer]')) return "main";
    if (active.closest('[role="group"][aria-label="CLI workspace"]')) return "cli";
    if (active.closest('[role="navigation"][aria-label="Team"]')) return "navigation";
    if (active.closest('[role="banner"]')) return "banner";
    return "elsewhere";
  });

async function openTwoTiles(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await page.evaluate((teamKey) => {
    const store = window.__stores!.useViewerStore.getState();
    store.setTerminalVisible(true);
    store.setNavCollapsed(teamKey, false);
  }, TEAM_KEY);
  // Every other workspace closed, so the tree holds the two tiles alone; the Foreman workspace
  // the start landed on can't be closed, and stays in the bottom slot.
  await page.evaluate(
    ([teamKey, keep]) => {
      const store = window.__stores!.useViewerStore.getState();
      for (const ws of store.workspaces[teamKey] ?? [])
        if (ws.id !== keep) store.closeWorkspace(teamKey, ws.id);
    },
    [TEAM_KEY, CONTENT_WS] as const,
  );
  await holdLayout(page, TEAM_KEY);
  // The content workspace and a notes tile beside it, then the Foreman workspace the start landed on.
  await writeLayout(page, TEAM_KEY, split("row", [leaf(CONTENT_WS), leaf(NOTES), leaf(FOREMAN)]));
  await expect(page.locator(`[data-tile-body="${NOTES}"]`)).toHaveCount(1);
  const shown = page.locator('[data-tile-body-layer] [data-tile-body][data-tile-shown="true"]');
  await expect(shown).toHaveCount(3);
  await expect(page.locator(`[data-tile-body="${FOREMAN}"][data-tile-shown="true"]`)).toHaveCount(
    1,
  );
  // The landing focused the Foreman's terminal, which keeps F6 for itself: the tiles' last focus
  // is the notes tile's tab instead, so F6 leaves the tiles.
  await page.locator(`[data-tile-frame="${NOTES}"]`).getByRole("tab").first().focus();
  // The window's default pins are on screen, in the open right pane's rail.
  await openRightPane(page);
  await expect(
    page.getByRole("complementary", { name: "Pinned" }).getByRole("button", { name: /pinned/ }),
  ).toHaveCount(2);
}

test("the regions are named landmarks and F6 and ⇧F6 walk them in order @p1", async ({ page }) => {
  await openTwoTiles(page);
  await expect(page.getByRole("banner")).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Team" })).toBeVisible();
  await expect(page.getByRole("main", { name: /^(Workspace|Group): \S/ })).toHaveCount(1);
  await expect(page.getByRole("group", { name: "CLI workspace" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Pinned" })).toBeVisible();
  await expect(page.getByTestId("workspace-bar-chrome")).toBeVisible();

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const walk = async (key: string, times: number) => {
    const seen: string[] = [];
    for (let i = 0; i < times; i++) {
      await page.keyboard.press(key);
      seen.push(await focusedRegion(page));
    }
    return seen;
  };
  // From outside every region, F6 starts at the first and wraps after the last; the active
  // workspace's header comes after the nav (a folder workspace's is its plain group header), the
  // tiles after it, their dividers after them, then the pinned edge and the bar.
  expect(await walk("F6", 9)).toEqual([
    "banner",
    "navigation",
    "header",
    "main",
    "dividers",
    "pinned",
    "strip",
    "cli",
    "banner",
  ]);
  expect(await walk("Shift+F6", 8)).toEqual([
    "cli",
    "strip",
    "pinned",
    "dividers",
    "main",
    "header",
    "navigation",
    "banner",
  ]);
});

test("F6 lands on the divider, whose arrows move it in 5% steps, and goes on from it @p1", async ({
  page,
}) => {
  await openTwoTiles(page);
  const sizes = () =>
    page.evaluate(
      (teamKey) =>
        window
          .__stores!.useViewerStore.getState()
          .foregroundLayout[teamKey]?.root?.sizes?.map((size: number) => Math.round(size)) ?? null,
      TEAM_KEY,
    );
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // Banner, nav, the workspace's header, the tiles, then their divider.
  for (let i = 0; i < 5; i++) await page.keyboard.press("F6");
  expect(await focusedRegion(page)).toBe("dividers");
  // The first divider, between the content and notes tiles.
  const [a, b, c] = (await sizes())!;
  await page.keyboard.press("ArrowRight");
  await expect.poll(sizes).toEqual([a + 5, b - 5, c]);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(sizes).toEqual([a - 5, b + 5, c]);
  // F6 leaves the dividers for the next stop, as from any other.
  await page.keyboard.press("F6");
  expect(await focusedRegion(page)).toBe("pinned");
});

test("a story workspace's header is the F6 stop after the nav and before the tiles @p1", async ({
  page,
}) => {
  await openTwoTiles(page);
  // Story 431's workspace becomes the team's active workspace, its header showing.
  await page.evaluate((teamKey) => {
    const store = window.__stores!.useViewerStore;
    const id = "story:431";
    store.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [teamKey]: [
          ...(s.workspaces[teamKey] ?? []),
          { id, kind: "story", storyId: "431", name: "431", cwd: "" } as never,
        ],
      },
      activeWorkspace: { ...s.activeWorkspace, [teamKey]: id },
    }));
  }, TEAM_KEY);
  await expect(page.getByRole("toolbar", { name: "Workspace header" })).toBeVisible();

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("F6");
    seen.push(await focusedRegion(page));
  }
  expect(seen).toEqual(["banner", "navigation", "header"]);
  await page.keyboard.press("F6");
  expect(await focusedRegion(page)).toBe("main");
  await page.keyboard.press("Shift+F6");
  expect(await focusedRegion(page)).toBe("header");
  await page.keyboard.press("Shift+F6");
  expect(await focusedRegion(page)).toBe("navigation");
});

test("another writer's change to the layout never moves focus @p1", async ({ page }) => {
  await openTwoTiles(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // Banner, nav, the workspace's header, then the tiles.
  for (let i = 0; i < 4; i++) await page.keyboard.press("F6");
  expect(await focusedRegion(page)).toBe("main");
  const before = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200));

  await writeLayout(page, TEAM_KEY, await treeWith(page, INBOX));
  await expect(page.locator(`[data-tile-body="${INBOX}"]`)).toHaveCount(1);
  expect(await focusedRegion(page)).toBe("main");
  expect(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200))).toBe(before);
});

test("two tiles in the window pass axe, and the page's landmarks are well formed @p1", async ({
  page,
}) => {
  await openTwoTiles(page);
  const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);
  const tiles = await new AxeBuilder({ page })
    .include("[data-tile-host-mount]")
    .include("[data-tile-body-layer]")
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(listed(tiles.violations)).toEqual([]);
  // Every tile body is in a landmark: the body layer is its own region, so none is left outside.
  const regions = await new AxeBuilder({ page })
    .include("[data-tile-host-mount]")
    .include("[data-tile-body-layer]")
    .withRules(["region"])
    .analyze();
  expect(listed(regions.violations)).toEqual([]);
  await expect(page.getByRole("region", { name: "Tiles" })).toHaveAttribute(
    "data-tile-body-layer",
    "",
  );
  // Over the whole window: one main, top-level banner and main, and each navigation named apart.
  const landmarks = await new AxeBuilder({ page })
    .withRules([
      "landmark-one-main",
      "landmark-no-duplicate-banner",
      "landmark-no-duplicate-main",
      "landmark-banner-is-top-level",
      "landmark-main-is-top-level",
      "landmark-complementary-is-top-level",
      "landmark-contentinfo-is-top-level",
      "landmark-unique",
    ])
    .analyze();
  expect(listed(landmarks.violations)).toEqual([]);
});
