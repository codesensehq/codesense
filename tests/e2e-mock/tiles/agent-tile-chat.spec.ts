// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { flipKey } from "./fixtures/flip-key";
import { domRendererHost, expect, test, type Page } from "./fixtures/terminal-renderer";
import type { SavedNode, TileHostPage } from "./fixtures/tile-host";
import { T1_ACTIONS } from "./t1-actions";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An agent moved into a tile in the app, with tiles on: its chat covers its parked terminal, the
 * tab bar's icon-only Chat | CLI switch and ⌘I flip between them, and neither the flip nor the
 * tile gestures around it re-create the xterm, drop a byte its PTY writes, or move a sibling
 * tile's body. A permission prompt the CLI raises shows "Input needed" in the activity row, and
 * is answered in the CLI.
 */

// The agents world's team, with `?worker=1`'s team worker: its handle is a team worker's, so a
// tile names it by an agent key.
const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SESSION = "sess-team-scout";
const KEY = `agent:${ORG}:default/scout`;
const WORLD = "/?agents=team&tiles=on&worker=1";

// Measured on the Linux WebKit runner, three interleaved runs each: after boot, this test took a
// median 34.9 s with these two lines against 61.3 s without them. It asserts DOM, attributes and
// text, never pixels, so it loses nothing it checks; the app on a Mac still draws at 2x, which
// this test no longer exercises.
test.use({ deviceScaleFactor: 1 });
test.use({ trace: { mode: "retain-on-failure", screenshots: false } });

const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const TREE = "/src/shared/tiling/mosaic-tree.ts";
const STORE = "/src/shared/stores/viewer-store.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";
const MANAGER = "/src/shared/terminal/terminal-manager.ts";
const HELD = "/src/features/viewer/stores/held-output-store.ts";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";

type OpenResult = { status: string; key?: string; reason?: string };

/** `openTerminalInTile` for the worker, as a Move to ▸ or a drop will call it. */
const openAgent = (page: Page, target: Record<string, unknown>) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, org, target]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name: "scout" };
      const rows = useInboxSessionsStore.getState().sessions;
      return openTerminalInTile(teamKey, ref, target, rows) as OpenResult;
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, target] as const,
  );

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** The worker's tile body, and every `.xterm` showing its session. */
const tile = (page: Page) => page.locator(`[data-tile-body="${KEY}"]`);
const agentDisplays = (page: Page) => page.locator(`[data-focus-pane="${SESSION}"] .xterm`);
/** The tile's ⋯, where its Chat and CLI rows are the first two. */
const moreOf = (page: Page) =>
  page
    .getByTestId("tile-tab-bar")
    .filter({ has: page.locator(`[data-tile-tab="${KEY}"]`) })
    .getByRole("button", { name: /^More for/ });
const viewRow = (page: Page, view: "chat" | "cli") =>
  page.getByRole("menuitemcheckbox", { name: view === "chat" ? /^Chat/ : /^CLI/ });
/** Opens ⋯ to read or pick a view row; `pick` clicks it, else the menu is closed again. */
async function withMenu(page: Page, run: () => Promise<void>) {
  await moreOf(page).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await run();
  if (await page.getByRole("menu").isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
const pickView = (page: Page, view: "chat" | "cli") =>
  withMenu(page, () => viewRow(page, view).click());

/** Marks the element `selector` matches as `name`, to tell later whether it is the same one. */
const mark = (page: Page, selector: string, name: string) =>
  page.locator(selector).evaluate((el, name) => {
    ((window as unknown as { marked?: Record<string, Element> }).marked ??= {})[name] = el;
  }, name);
const same = (page: Page, selector: string, name: string) =>
  page
    .locator(selector)
    .evaluate(
      (el, name) => (window as unknown as { marked: Record<string, Element> }).marked[name] === el,
      name,
    );
const XTERM = `[data-tile-body="${KEY}"] [data-focus-pane="${SESSION}"] .xterm`;
const SIBLING = `[data-tile-body="${CONTENT_WS}"]`;

const write = (page: Page, text: string) =>
  page.evaluate(
    ([session, text]) =>
      (
        window as unknown as { __mockTerminalWrite(session: string, text: string): void }
      ).__mockTerminalWrite(session, text),
    [SESSION, text] as const,
  );

/** The worker display's buffer as text and the last output seq it applied. */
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
      return {
        text: lines.map((line) => line.trimEnd()).join("\n"),
        seq: terminalManager.appliedSeq(session) as number | null,
      };
    },
    [MANAGER, SESSION] as const,
  );
const textOf = async (page: Page) => (await displayOf(page)).text;

/** The webview's renderer, the override that chose it, and whether the worker's display holds a
 *  WebGL lease. */
const rendererOf = (page: Page) =>
  page.evaluate(
    async ([module, session]) => {
      const { terminalManager } = await import(/* @vite-ignore */ module);
      const choice = terminalManager.chooseRenderer();
      return {
        renderer: choice?.renderer as string | undefined,
        override: choice?.override as string | undefined,
        leased: (terminalManager.webglLease(session)?.leased ?? null) as boolean | null,
      };
    },
    [MANAGER, SESSION] as const,
  );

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

/** The layout's move op: the agent's tile placed on the other side of `beside`. */
const placeBeside = (page: Page, side: "before" | "after") =>
  page.evaluate(
    ([module, teamKey, key, beside, side]) =>
      import(/* @vite-ignore */ module).then(({ useViewerStore }) =>
        useViewerStore
          .getState()
          .placeWorkspaceTile(teamKey, key, { targetWorkspaceId: beside, axis: "row", side }),
      ),
    [STORE, TEAM_KEY, KEY, CONTENT_WS, side] as const,
  );

const setTerminalVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => window.__stores!.useViewerStore.getState().setTerminalVisible(v), visible);

/** Lines the worker's parked display holds, as its switch counts them. */
const heldLines = (page: Page) =>
  page.evaluate(
    async ([module, session]) => {
      const { useHeldOutputStore } = await import(/* @vite-ignore */ module);
      return (useHeldOutputStore.getState().bySession[session] ?? 0) as number;
    },
    [HELD, SESSION] as const,
  );

/** The held count once it reads the same across two animation frames, the write coalescer's
 *  interval, so no flush or re-show is still on its way to it. */
const settledHeld = (page: Page) =>
  page.evaluate(
    async ([module, session]) => {
      const { useHeldOutputStore } = await import(/* @vite-ignore */ module);
      const read = () => (useHeldOutputStore.getState().bySession[session] ?? 0) as number;
      const frames = () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let last = read();
      for (;;) {
        await frames();
        const now = read();
        if (now === last) return now;
        last = now;
      }
    },
    [HELD, SESSION] as const,
  );

/** A permission ask on the worker in the host's needs-you set, or none. */
const setNeeds = (page: Page, kind: "permission" | null) =>
  page.evaluate(
    ([session, org, kind]) => {
      const set = (
        window as unknown as {
          __mockNeedsYou: { put(row: unknown): void; remove(id: string): void };
        }
      ).__mockNeedsYou;
      const id = `agent:${session}:permission`;
      if (kind === null) set.remove(id);
      else set.put({ id, kind, session, org, team: "default", workItem: null });
    },
    [SESSION, ORG, kind] as const,
  );

/** The tile shows `view`: its switch says so, and its chat covers the terminal or not. */
async function expectView(page: Page, view: "chat" | "cli") {
  await withMenu(page, async () => {
    await expect(viewRow(page, view)).toHaveAttribute("aria-checked", "true");
    await expect(viewRow(page, view === "chat" ? "cli" : "chat")).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
  const composer = tile(page).getByPlaceholder("Message Scout");
  if (view === "chat") await expect(composer).toBeVisible();
  else await expect(composer).toBeHidden();
}

test("an agent in a tile flips Chat and CLI over one display, through the tile gestures @p0", async ({
  page,
  browserName,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  // A step of its own, so a report gives the cold start's share of the test's time: the first
  // tile test in a worker pays for the dev server's cold transforms here.
  await test.step("boot", async () => {
    await page.goto(WORLD);
    await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
    await expect.poll(() => viewerLoaded(page)).toBe(true);
  });
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);

  expect(await openAgent(page, { beside: CONTENT_WS, axis: "row", side: "after" })).toEqual({
    status: "opened",
    key: KEY,
  });
  await expect(tile(page)).toHaveCount(1);
  await expect(page.locator(XTERM)).toHaveCount(1);
  await expect(agentDisplays(page)).toHaveCount(1);
  await mark(page, XTERM, "xterm");
  await mark(page, SIBLING, "sibling");

  // No switch in the tab bar: Chat and CLI are the first two rows of ⋯, and the chat holds the
  // whole thread.
  await expect(page.getByTestId(`chat-cli-switch-${SESSION}`)).toHaveCount(0);
  await withMenu(page, async () => {
    const rows = page.getByRole("menu").getByRole("menuitemcheckbox");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("Chat");
    await expect(rows.last()).toContainText("CLI");
  });
  await expect(page.locator(`[data-testid="terminal-grid-caption-${SESSION}"]`)).toHaveCount(0);
  await expectView(page, "chat");
  await expect(tile(page)).toContainText("Map every caller of the token refresh");
  await expect(tile(page)).toContainText("only the session keeper retries");

  // Bytes written while the chat covers the CLI are held for the parked display and counted.
  await expect.poll(async () => (await displayOf(page)).seq).not.toBeNull();
  const before = (await displayOf(page)).seq!;
  const chunks = ["under ", "the ", "chat\r\n"];
  for (const chunk of chunks) await write(page, chunk);
  await expect.poll(() => heldLines(page)).toBeGreaterThan(0);

  // ⌘I on the focused tile: Chat → CLI → Chat, the same display throughout. The CLI applies
  // every held byte, with no gap: a seq is the session's output length.
  await tile(page).locator(`[data-tile-tab="${KEY}"]`).first().click();
  await flipKey(page);
  await expectView(page, "cli");
  await expect.poll(() => textOf(page)).toContain("under the chat");
  await expect.poll(async () => (await displayOf(page)).seq).toBe(before + chunks.join("").length);
  expect(await same(page, XTERM, "xterm")).toBe(true);
  // Focus followed the view into the CLI: the tile says it is focused, as the agent-open timing
  // reads it.
  await expect(page.locator(`[data-session-id="${SESSION}"][data-focused="true"]`)).toHaveCount(1);
  // The shown CLI draws on the renderer the fixture leaves it: DOM by the override, with no WebGL
  // lease, for WebKit on a Linux host; else the app's WebGL, holding the lease, so the flips
  // exercise the lease swap.
  expect(await rendererOf(page)).toEqual(
    domRendererHost(browserName)
      ? { renderer: "dom", override: "dom", leased: false }
      : { renderer: "webgl", override: undefined, leased: true },
  );
  await flipKey(page);
  await expectView(page, "chat");
  expect(await same(page, XTERM, "xterm")).toBe(true);

  // The tile gestures keep the display, its held stream and count, and the sibling tile's body.
  // They are the T1 table's gestures done in the app, where the table's own ops drive the kit
  // harness; its ⌘I row runs here as it is, over the agent's tile.
  const flipRow = T1_ACTIONS.find((action) => action.name === "⌘I there and back")!;
  const appHost = { flip: () => flipKey(page) } as Pick<TileHostPage, "flip"> as TileHostPage;
  const start = (await displayOf(page)).seq!;
  const written: string[] = [];
  for (const [name, run, holds] of [
    ["resize", () => setSizes(page, [30, 70]), []],
    [
      flipRow.name,
      async () => {
        await tile(page).locator(`[data-tile-tab="${KEY}"]`).first().click();
        await flipRow.run(appHost);
      },
      [],
    ],
    ["move", () => placeBeside(page, "before"), []],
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
      "hide and show",
      async () => {
        await setTerminalVisible(page, false);
        await setTerminalVisible(page, true);
      },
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
      // The CLI shown on the way applied every held line.
      if (name === flipRow.name) await expect.poll(() => heldLines(page), name).toBe(0);
      await expect
        .poll(async () => {
          const ids = JSON.stringify(await treeWith(page, "same"));
          return [KEY, NOTES, INBOX].filter((key) => ids.includes(`"${key}"`));
        }, name)
        .toEqual([KEY, ...holds]);
      await expect(page.locator(XTERM)).toHaveCount(1);
      expect(await same(page, XTERM, "xterm"), name).toBe(true);
      // Hiding the section takes the tile host down and showing it draws a workspace body again,
      // so only the agent's parked display is held to its node.
      if (name !== "hide and show") expect(await same(page, SIBLING, "sibling"), name).toBe(true);
      else await mark(page, SIBLING, "sibling");
      await expectView(page, "chat");
      // The count to beat, read once the gesture has settled: parking can flush a stray line
      // into it, and a display shown again on the way (notifyShown) resets it to 0.
      const held = await settledHeld(page);
      const line = `after ${name}\r\n`;
      written.push(line);
      await write(page, line);
      await expect.poll(() => heldLines(page), name).toBeGreaterThan(held);
    });
  }
  await tile(page).locator(`[data-tile-tab="${KEY}"]`).first().click();
  await flipKey(page);
  await expectView(page, "cli");
  await expect.poll(async () => (await displayOf(page)).seq).toBe(start + written.join("").length);
  for (const line of written) expect(await textOf(page)).toContain(line.trimEnd());
  await expect.poll(() => heldLines(page)).toBe(0);
  await pickView(page, "chat");
  await expectView(page, "chat");

  // A permission prompt: the activity row says the CLI needs input, Open its CLI flips to it,
  // and once the prompt is answered there the row is back to the agent's work.
  await setNeeds(page, "permission");
  const row = tile(page).getByTestId("agent-activity-row");
  await expect(row).toHaveAttribute("data-state", "input-needed");
  await expect(row).toContainText("Input needed");
  await row.getByRole("button", { name: "Open its CLI" }).click();
  await expectView(page, "cli");
  await page.locator(XTERM).click();
  await page.keyboard.type("1");
  await setNeeds(page, null);
  await pickView(page, "chat");
  await expectView(page, "chat");
  await expect(row).toHaveAttribute("data-state", "working");
  expect(await same(page, XTERM, "xterm")).toBe(true);
  await expect(agentDisplays(page)).toHaveCount(1);
});
