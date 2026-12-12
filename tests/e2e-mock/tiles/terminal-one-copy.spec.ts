// SPDX-License-Identifier: MIT
import {
  activeTeamKey,
  bottomSlotOn,
  holdLayout,
  mainSlotOn,
  skipForemanLanding,
  slotShowsInItsProject,
  tilesFillWindow,
  writeLayout,
} from "./fixtures/app-layout";
import { domRendererHost, expect, test, type Page } from "./fixtures/terminal-renderer";
import type { SavedNode } from "./fixtures/tile-host";

slotShowsInItsProject(test);
test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A terminal moved into a tile in the app itself, with tiles on (`?tiles=on`): the same session
 * keeps its one display, which leaves the strip and tray for the tile, hears every byte its PTY
 * writes after the move, and survives the tile gestures around it. A second open makes no copy.
 * The tile host owns every terminal body, so no display mounts outside it; the tile tab's ×
 * asks before it ends a shell that runs a job, and its End prunes the tile.
 */

// The agents world's team, whose content workspace runs a shell.
const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SHELL = "demo-shell";

const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const TREE = "/src/shared/tiling/mosaic-tree.ts";
// A tile beside the terminal's, and one another writer adds.
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const STORE = "/src/shared/stores/viewer-store.ts";

type OpenResult = { status: string; key?: string; reason?: string };

/** `openTerminalInTile` for the shell, as a Move to ▸ or a drop will call it. */
const openShell = (page: Page, target: Record<string, unknown>, teamKey = TEAM_KEY) =>
  page.evaluate(
    async ([module, teamKey, tabId, target]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ module);
      return openTerminalInTile(teamKey, { kind: "shell", tabId }, target, null) as OpenResult;
    },
    [TILES, teamKey, SHELL, target] as const,
  );

/** Where the layout lists the shell: its workspace's strip, its Hidden tabs, or a tile. */
const listedIn = (page: Page) =>
  page.evaluate(
    async ([module, teamKey, ws, tabId]) => {
      const { selectWorkspaceKey, useViewerStore } = await import(/* @vite-ignore */ module);
      const s = useViewerStore.getState();
      const layout = s.terminalLayout.byKey[selectWorkspaceKey(s, teamKey, ws)] ?? {};
      const has = (tabs?: Array<{ id: string }>) => (tabs ?? []).some((t) => t.id === tabId);
      return { strip: has(layout.tabs), tray: has(layout.hiddenTabs), tile: has(layout.tiledTabs) };
    },
    [STORE, TEAM_KEY, CONTENT_WS, SHELL] as const,
  );

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** Every `.xterm` showing the shell's session. */
const shellDisplays = (page: Page) => page.locator(`[data-focus-pane="${SHELL}"] .xterm`);

/** Marks the shell's display element, to tell later whether it is the same one. */
const markDisplay = (page: Page) =>
  shellDisplays(page).evaluate((el) => {
    (window as unknown as { shellDisplay: Element }).shellDisplay = el;
  });
const sameDisplay = (page: Page) =>
  shellDisplays(page).evaluate(
    (el) => (window as unknown as { shellDisplay: Element }).shellDisplay === el,
  );

const write = (page: Page, text: string) =>
  page.evaluate(
    ([session, text]) =>
      (
        window as unknown as { __mockTerminalWrite(session: string, text: string): void }
      ).__mockTerminalWrite(session, text),
    [SHELL, text] as const,
  );

/** Starts `command` in the shell, as the process probe reads it. */
const run = (page: Page, command: string) =>
  page.evaluate(
    ([session, command]) =>
      (
        window as unknown as {
          __mockTerminalRun(session: string, command: string | null): void;
        }
      ).__mockTerminalRun(session, command),
    [SHELL, command] as const,
  );

/** The terminal displays mounted outside the tile host (a parked display is mounted nowhere). */
const displaysOutsideHost = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll(".xterm")].filter(
        (el) =>
          !el.closest("[data-tile-host-mount], [data-tile-body-layer]") &&
          !el.closest("#cs-terminal-parking"),
      ).length,
  );

const MANAGER = "/src/shared/terminal/terminal-manager.ts";

/** The shell display's buffer as text, a row the width wrapped joined to the one before, and
 *  the last output seq it applied. */
const displayOf = (page: Page) =>
  page.evaluate(
    async ([module, session]) => {
      const { terminalManager } = await import(/* @vite-ignore */ module);
      const buffer = terminalManager.terminal(session)?.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < (buffer?.length ?? 0); i++) {
        const line = buffer!.getLine(i);
        const row = line?.translateToString() ?? "";
        if (line?.isWrapped && lines.length) lines[lines.length - 1] += row;
        else lines.push(row);
      }
      const text = lines.map((line) => line.trimEnd()).join("\n");
      return { text, seq: terminalManager.appliedSeq(session) as number | null };
    },
    [MANAGER, SHELL] as const,
  );
const textOf = async (page: Page) => (await displayOf(page)).text;

/** The renderer the app chose for its terminals, and the override that forced it, if any. */
const rendererOf = (page: Page) =>
  page.evaluate(async (module) => {
    const { terminalManager } = await import(/* @vite-ignore */ module);
    const choice = terminalManager.chooseRenderer();
    return {
      renderer: choice?.renderer as string | undefined,
      override: choice?.override as string | undefined,
    };
  }, MANAGER);

/** The team's tree after `change` (`append` or `prune` of `key`), as another writer saves it. */
const treeWith = (page: Page, change: "append" | "prune" | "same", key = "") =>
  page.evaluate(
    async ([store, tree, teamKey, change, key]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      const { appendLeaf, pruneLeaf } = await import(/* @vite-ignore */ tree);
      const root = useViewerStore.getState().foregroundLayout[teamKey]?.root ?? null;
      if (change === "append") return appendLeaf(root, key) as SavedNode;
      if (change === "prune") return pruneLeaf(root, key) as SavedNode;
      return root as SavedNode;
    },
    [STORE, TREE, TEAM_KEY, change, key] as const,
  );

const setSizes = (page: Page, sizes: number[]) =>
  page.evaluate(
    ([module, teamKey, sizes]) =>
      import(/* @vite-ignore */ module).then(({ useViewerStore }) =>
        useViewerStore.getState().setForegroundNodeSizes(teamKey, [], sizes),
      ),
    [STORE, TEAM_KEY, sizes] as const,
  );

const placeBeside = (page: Page, key: string, beside: string, side: "before" | "after") =>
  page.evaluate(
    ([module, teamKey, key, beside, side]) =>
      import(/* @vite-ignore */ module).then(({ useViewerStore }) =>
        useViewerStore
          .getState()
          .placeWorkspaceTile(teamKey, key, { targetWorkspaceId: beside, axis: "row", side }),
      ),
    [STORE, TEAM_KEY, key, beside, side] as const,
  );

/** Where each mounted tile host is: in the terminal section, in main's slot, or anywhere else. */
const hostPlaces = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-tile-host-mount]")].map((el) =>
      el.closest('[data-testid="terminal-section"]')
        ? "section"
        : el.closest('[data-workspace-slot="main"]')
          ? "main"
          : "elsewhere",
    ),
  );
/** Where the one tile host belongs: main's slot with it on, else the terminal section. */
const hostPlace = async (page: Page) => ((await mainSlotOn(page)) ? "main" : "section");

const setTerminalVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => window.__stores!.useViewerStore.getState().setTerminalVisible(v), visible);

test("one tile host mounts in the terminal section while it shows; hidden, the file viewer shows and no tile @p0", async ({
  page,
}) => {
  await page.goto("/?agents=team&tiles=on");
  // A cold dev server still serves the app's modules past the 5 s default, so the boot waits longer.
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  // The bottom slot hides as the pane did, keeping its top edge to open it again; with main's
  // slot on, the host is main's and stays.
  const slot = await bottomSlotOn(page);
  const main = await mainSlotOn(page);
  const place = await hostPlace(page);
  for (const visible of [true, false, true]) {
    await setTerminalVisible(page, visible);
    await expect.poll(() => hostPlaces(page)).toEqual(visible || main ? [place] : []);
    if (!visible && !main) {
      await expect(page.getByTestId("workbench-viewer-region")).toBeVisible();
      await expect(page.locator("[data-tile-frame]")).toHaveCount(0);
    }
    if (slot)
      await expect(page.getByRole("button", { name: /^Expand bottom slot/ })).toHaveCount(
        visible ? 0 : 1,
      );
  }
  expect(await displaysOutsideHost(page)).toBe(0);
});

test("a terminal moved into a tile keeps its one display and its session @p0", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  // The team, the saved trees and the terminal layout are read, so the view stops settling. The
  // boot waits as long as on a cold dev server.
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await tilesFillWindow(page);
  await holdLayout(page, TEAM_KEY);
  await expect(shellDisplays(page)).toHaveCount(1);
  await markDisplay(page);
  expect(await listedIn(page)).toEqual({ strip: true, tray: false, tile: false });

  // One tile host draws the workspaces: no terminal display mounts outside it.
  expect(await hostPlaces(page)).toEqual([await hostPlace(page)]);
  expect(await displaysOutsideHost(page)).toBe(0);

  const beside = { beside: CONTENT_WS, axis: "row", side: "after" };

  // Into a new tile beside its workspace's.
  expect(await openShell(page, beside)).toEqual({
    status: "opened",
    key: SHELL,
  });
  await expect.poll(() => listedIn(page)).toEqual({ strip: false, tray: false, tile: true });
  const inTile = page.locator(`[data-tile-body="${SHELL}"] [data-focus-pane="${SHELL}"] .xterm`);
  await expect(inTile).toHaveCount(1);
  await expect(shellDisplays(page)).toHaveCount(1);
  expect(await sameDisplay(page)).toBe(true);
  // It draws on the renderer the shared fixture leaves it: DOM by the override for WebKit on a
  // Linux host, else the app's own WebGL.
  expect(await rendererOf(page)).toEqual(
    domRendererHost(browserName)
      ? { renderer: "dom", override: "dom" }
      : { renderer: "webgl", override: undefined },
  );
  // No caption over it: the tile's tab bar names it.
  await expect(page.locator(`[data-testid="terminal-grid-caption-${SHELL}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-tile-body="${SHELL}"] [data-tile-tab="${SHELL}"]`)).toHaveCount(
    1,
  );

  // Its scrollback is there, and bytes written after the move reach it with no gap: a seq is
  // the session's output length, so the display has applied every byte written.
  await expect.poll(() => textOf(page)).toContain("README.md");
  const before = (await displayOf(page)).seq ?? -1;
  const chunks = ["after ", "the ", "move\r\n"];
  for (const chunk of chunks) await write(page, chunk);
  await expect.poll(() => textOf(page)).toContain("after the move");
  await expect.poll(async () => (await displayOf(page)).seq).toBe(before + chunks.join("").length);

  // A second open makes no second copy, and an open from a tree that does not hold its tile
  // is refused rather than showing it twice.
  expect((await openShell(page, { cell: SHELL })).status).toBe("focused");
  expect(await openShell(page, { cell: SHELL }, `${TEAM_KEY.split(":")[0]}:other`)).toEqual({
    status: "refused",
    reason: "This terminal is already open in another tile.",
  });
  await expect(shellDisplays(page)).toHaveCount(1);

  // The tile gestures of the action table, in the app, keep the display: the same element,
  // still the shell's session.
  // Each step names the tiles its tree then holds beside the terminal's, so a step that did
  // nothing fails.
  for (const [name, run, holds] of [
    ["resize", () => setSizes(page, [30, 70]), []],
    ["move", () => placeBeside(page, SHELL, CONTENT_WS, "before"), []],
    [
      "split",
      async () => writeLayout(page, TEAM_KEY, await treeWith(page, "append", NOTES)),
      [NOTES],
    ],
    [
      "sibling close",
      async () => writeLayout(page, TEAM_KEY, await treeWith(page, "prune", NOTES)),
      [],
    ],
    [
      "re-seed with equal keys",
      async () => writeLayout(page, TEAM_KEY, await treeWith(page, "same")),
      [],
    ],
    [
      "another writer's rev adds a leaf",
      async () => writeLayout(page, TEAM_KEY, await treeWith(page, "append", INBOX)),
      [INBOX],
    ],
    ["resize back", () => setSizes(page, [50, 50]), [INBOX]],
  ] as const) {
    await test.step(name, async () => {
      await run();
      await expect
        .poll(async () => {
          const ids = JSON.stringify(await treeWith(page, "same"));
          return [SHELL, NOTES, INBOX].filter((key) => ids.includes(`"${key}"`));
        }, name)
        .toEqual([SHELL, ...holds]);
      await expect(inTile).toHaveCount(1);
      expect(await sameDisplay(page), name).toBe(true);
    });
  }
  await write(page, "after the gestures\r\n");
  await expect.poll(() => textOf(page)).toContain("after the gestures");
  expect(await hostPlaces(page)).toEqual([await hostPlace(page)]);
  expect(await displaysOutsideHost(page)).toBe(0);

  // Its tile tab's × with a job running asks first, naming the job; Cancel keeps it all.
  await run(page, "sleep 100");
  const close = page
    .locator(`[data-tile-body="${SHELL}"]`)
    .getByRole("button", { name: /^Close / });
  const dialog = page.getByTestId("end-confirm-dialog");
  await close.click();
  await expect(dialog.getByTestId("end-confirm-running")).toContainText("sleep 100");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(inTile).toHaveCount(1);
  expect(await sameDisplay(page)).toBe(true);
  expect(await listedIn(page)).toEqual({ strip: false, tray: false, tile: true });

  // End ends it: the emptied tile leaves the tree, and the terminal is in no strip or tray.
  await close.click();
  await dialog.getByRole("button", { name: "End", exact: true }).click();
  await expect
    .poll(async () => JSON.stringify(await treeWith(page, "same")).includes(`"${SHELL}"`))
    .toBe(false);
  await expect(shellDisplays(page)).toHaveCount(0);
  await expect.poll(() => listedIn(page)).toEqual({ strip: false, tray: false, tile: false });
});

/** What the window wrote to the shell's PTY, joined. */
const ptyInput = (page: Page) =>
  page.evaluate(
    (session) =>
      (window as unknown as { __mockPtyWrites: [string, string][] }).__mockPtyWrites
        .filter(([s]) => s === session)
        .map(([, data]) => data)
        .join(""),
    SHELL,
  );

test("in a tile, typed keys and ⌃C reach its PTY, and ⌘⌥] cycles the workspace once and types nothing @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await tilesFillWindow(page);
  await holdLayout(page, TEAM_KEY);
  expect(await openShell(page, { beside: CONTENT_WS, axis: "row", side: "after" })).toEqual({
    status: "opened",
    key: SHELL,
  });
  const inTile = page.locator(`[data-tile-body="${SHELL}"] [data-focus-pane="${SHELL}"] .xterm`);
  await expect(inTile).toHaveCount(1);
  await inTile.click();

  await page.keyboard.type("echo hi");
  await page.keyboard.press("Control+c");
  await expect.poll(() => ptyInput(page)).toContain("echo hi");
  await expect.poll(() => ptyInput(page)).toContain("\u0003");

  // The cycle key is the app's: one workspace step, and no byte reaches the shell.
  const typed = (await ptyInput(page)).length;
  await page.evaluate(() => {
    const store = window.__stores!.useViewerStore;
    const cycle = store.getState().cycleWorkspace;
    const w = window as unknown as { cycles: string[] };
    w.cycles = [];
    store.setState({
      cycleWorkspace: ((teamKey: string, direction: string) => {
        w.cycles.push(direction);
        return cycle(teamKey, direction as never);
      }) as typeof cycle,
    });
  });
  const before = await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
    TEAM_KEY,
  );
  await page.keyboard.press("ControlOrMeta+Alt+BracketRight");
  await expect
    .poll(() =>
      page.evaluate(
        (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
        TEAM_KEY,
      ),
    )
    .not.toBe(before);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { cycles: string[] }).cycles)).toEqual([
    "next",
  ]);
  expect((await ptyInput(page)).length).toBe(typed);
});
