// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { evaluateRetried, type Answers } from "./fixtures/evaluate";
import { flipKey } from "./fixtures/flip-key";
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Agents in tiles keep what the agent chat gives: with two or four agent tiles, each tile's
 * Chat | CLI flips on its own and keeps its view as focus moves between them, and an agent tile
 * at the 250 × 250 floor still shows its thread, composer, Chat | CLI rows and Dev | Party rooms with
 * nothing scrolling sideways.
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";
const STORE = "/src/shared/stores/viewer-store.ts";

const WORKERS = ["scout", "lark", "wren", "finch"] as const;
type Worker = (typeof WORKERS)[number];
const keyOf = (name: Worker) => `agent:${ORG}:default/${name}`;
const titled = (name: Worker) => name[0].toUpperCase() + name.slice(1);

/** The page's answers, each call's runs by id (a retry of a run keeps its id), and a gate a check
 *  may set to hold every run at its first await until the check opens it. */
type OpenPage = Answers & {
  __openRuns?: Record<string, string[]>;
  __openGate?: Promise<void>;
  __openGateOpen?: () => void;
};

/** `openTerminalInTile` for the worker `name`, as a Move to ▸ or a drop will call it. The page
 *  keeps each call's answer by its id, claimed before the first await, so a retried call answers
 *  as its first run did even while that run is still pending. */
const openAgent = (
  page: Page,
  name: Worker,
  target: Record<string, unknown>,
  call: string = randomUUID(),
  run: string = randomUUID(),
) =>
  evaluateRetried(
    page,
    ([tiles, sessions, teamKey, org, name, target, call, run]) => {
      const w = window as unknown as OpenPage;
      const runs = ((w.__openRuns ??= {})[call] ??= []);
      if (!runs.includes(run)) runs.push(run);
      const answers = (w.__openAnswers ??= {});
      return (answers[call] ??= (async () => {
        await w.__openGate;
        const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
        const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
        const ref = { kind: "agent", org, team: "default", name };
        const rows = useInboxSessionsStore.getState().sessions;
        return openTerminalInTile(teamKey, ref, target, rows);
      })()) as Promise<{ status: string; key?: string }>;
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, name, target, call, run] as const,
  );

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

async function openWorld(page: Page, workers: number, viewport = { width: 2200, height: 950 }) {
  await page.setViewportSize(viewport);
  await page.goto(`/?agents=team&tiles=on&worker=${workers}`);
  await expect.poll(() => activeTeamKey(page), { timeout: 20_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
}

const tile = (page: Page, name: Worker) => page.locator(`[data-tile-body="${keyOf(name)}"]`);
/** The tile's ⋯. */
const moreOf = (page: Page, name: Worker) =>
  page
    .getByTestId("tile-tab-bar")
    .filter({ has: page.locator(`[data-tile-tab="${keyOf(name)}"]`) })
    .getByRole("button", { name: /^More for/ });
/** The tile bar's flip: one icon, the view the tile is not showing; `data-view` is the one it is.
 *  A bar under 420 px has none, and its ⋯ names the other view instead. */
const flipOf = (page: Page, name: Worker) =>
  page
    .getByTestId("tile-tab-bar")
    .filter({ has: page.locator(`[data-tile-tab="${keyOf(name)}"]`) })
    .locator('[data-testid^="chat-cli-flip-"]');
const otherRow = (page: Page) => page.getByRole("menu").locator("[data-agent-view-row]");
/** Opens the tile's ⋯ to read or pick, then closes it if the run left it open. */
async function withMenu(page: Page, name: Worker, run: () => Promise<void>) {
  await moreOf(page, name).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await run();
  if (await page.getByRole("menu").isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
/** The view the worker's tile shows, read from its flip, or from the ⋯ row naming the other. */
async function viewOf(page: Page, name: Worker): Promise<"chat" | "cli"> {
  const flip = flipOf(page, name);
  if ((await flip.count()) > 0) return (await flip.getAttribute("data-view")) as "chat" | "cli";
  let other: string | null = null;
  await withMenu(page, name, async () => {
    other = await otherRow(page).getAttribute("data-agent-view-row");
  });
  return other === "chat" ? "cli" : "chat";
}
/** Picks `view` with the flip, or with the ⋯ row in a narrow bar; nothing if it shows already. */
async function pickView(page: Page, name: Worker, view: "chat" | "cli") {
  if ((await viewOf(page, name)) === view) return;
  const flip = flipOf(page, name);
  if ((await flip.count()) > 0) await flip.getByRole("button").click();
  else await withMenu(page, name, () => otherRow(page).click());
}
const focusTile = (page: Page, name: Worker) =>
  tile(page, name)
    .locator(`[data-tile-tab="${keyOf(name)}"]`)
    .first()
    .click();

/** The worker's tile shows `view`: its flip (or its ⋯) says so, and its composer shows or not. */
async function expectView(page: Page, name: Worker, view: "chat" | "cli") {
  await expect.poll(() => viewOf(page, name)).toBe(view);
  const composer = tile(page, name).getByPlaceholder(`Message ${titled(name)}`);
  if (view === "chat") await expect(composer).toBeVisible();
  else await expect(composer).toBeHidden();
}

async function expectViews(page: Page, views: Partial<Record<Worker, "chat" | "cli">>) {
  for (const [name, view] of Object.entries(views)) await expectView(page, name as Worker, view);
}

for (const count of [2, 4] as const) {
  test(`${count} agent tiles flip Chat and CLI each on its own, through focus changes @p0`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openWorld(page, count);
    const [a, b, c, d] = WORKERS;
    const placed: [Worker, Record<string, unknown>][] = [
      [a, { beside: CONTENT_WS, axis: "row", side: "after" }],
      [b, { beside: keyOf(a), axis: "row", side: "after" }],
      [c, { beside: keyOf(a), axis: "column", side: "after" }],
      [d, { beside: keyOf(b), axis: "column", side: "after" }],
    ];
    for (const [name, target] of placed.slice(0, count)) {
      expect(await openAgent(page, name, target)).toEqual({ status: "opened", key: keyOf(name) });
      await expect(tile(page, name)).toHaveCount(1);
    }
    const shown = WORKERS.slice(0, count);
    const all = (view: "chat" | "cli") => Object.fromEntries(shown.map((name) => [name, view]));
    await expectViews(page, all("chat"));

    // Picking one tile's CLI row flips that tile alone.
    await pickView(page, a, "cli");
    await expectViews(page, { ...all("chat"), [a]: "cli" });

    // ⌘I flips the focused tile alone; the first keeps its CLI as focus leaves it.
    await focusTile(page, b);
    await flipKey(page);
    await expectViews(page, { ...all("chat"), [a]: "cli", [b]: "cli" });

    // Focus back on the first: ⌘I turns it back to its chat, the second keeps its CLI.
    await focusTile(page, a);
    await flipKey(page);
    await expectViews(page, { ...all("chat"), [b]: "cli" });

    // Every other tile kept its chat through each focus change.
    for (const name of shown.slice(2)) {
      await focusTile(page, name);
      await expectViews(page, { ...all("chat"), [b]: "cli" });
    }
  });
}

/** Elements in the tile whose content runs past their width with a sideways scroll, by test id
 *  or tag, and whether the tile itself is wider than its frame. */
const sidewaysScrolls = (page: Page, name: Worker) =>
  tile(page, name).evaluate((body) => {
    const over: string[] = [];
    for (const el of [body, ...body.querySelectorAll<HTMLElement>("*")]) {
      if (el.closest(".xterm")) continue;
      const { overflowX } = getComputedStyle(el);
      const scrolls = overflowX === "auto" || overflowX === "scroll" || el === body;
      if (scrolls && el.scrollWidth > el.clientWidth + 1)
        over.push(el.dataset.testid ?? el.className.toString().split(" ")[0] ?? el.tagName);
    }
    return over;
  });

test("an agent tile at the 250 × 250 floor keeps its thread, composer, switch and Party room @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openWorld(page, 1, { width: 1600, height: 950 });
  // Two runs of one call that overlap in the page open the agent once: both answer "opened".
  // The gate holds the first run at its first await until the second has started, so the two
  // overlap on every run rather than by timing.
  const target = { beside: CONTENT_WS, axis: "row", side: "after" };
  const call = randomUUID();
  await page.evaluate(() => {
    const w = window as unknown as OpenPage;
    w.__openGate = new Promise((open) => (w.__openGateOpen = open));
  });
  const both = Promise.all([
    openAgent(page, "scout", target, call),
    openAgent(page, "scout", target, call),
  ]);
  // Settled here too, so a failed poll below leaves no rejection unhandled at teardown.
  both.catch(() => {});
  const runs = (call: string) =>
    page.evaluate((call) => (window as unknown as OpenPage).__openRuns?.[call]?.length ?? 0, call);
  try {
    await expect.poll(() => runs(call)).toBe(2);
  } finally {
    await page.evaluate(() => (window as unknown as OpenPage).__openGateOpen?.());
  }
  expect(await both).toEqual([
    { status: "opened", key: keyOf("scout") },
    { status: "opened", key: keyOf("scout") },
  ]);
  const body = tile(page, "scout");
  await expect(body).toHaveCount(1);
  await expectView(page, "scout", "chat");

  // The content folder and the agent side by side, the row shared so the agent's tile is 255 px
  // wide, then the window shortened until it is 255 px tall: just above the 250 px floor, where
  // it would fold to a rail.
  await writeLayout(page, TEAM_KEY, split("row", [leaf(CONTENT_WS), leaf(keyOf("scout"))]));
  const frame = page.locator(`[data-tile-frame="${keyOf("scout")}"]`);
  const row = await page.locator("[data-tile-host]").boundingBox();
  const share = (255 / row!.width) * 100;
  await page.evaluate(
    ([module, teamKey, sizes]) =>
      import(/* @vite-ignore */ module).then(({ useViewerStore }) =>
        useViewerStore.getState().setForegroundNodeSizes(teamKey, [], sizes),
      ),
    [STORE, TEAM_KEY, [100 - share, share]] as const,
  );
  const nearFloor = (px: number) => px >= 250 && px <= 262;
  await expect.poll(async () => nearFloor((await frame.boundingBox())!.width)).toBe(true);
  const tall = (await frame.boundingBox())!.height;
  await page.setViewportSize({ width: 1600, height: Math.round(950 - (tall - 255)) });
  await expect.poll(async () => nearFloor((await frame.boundingBox())!.height)).toBe(true);
  const box = (await frame.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(250);
  expect(box.height).toBeGreaterThanOrEqual(250);

  // The thread's latest message, the composer and the ⋯ (its menu names the other view), inside the frame.
  const inFrame = async (locator: ReturnType<Page["locator"]>) => {
    await expect(locator).toBeVisible();
    const at = (await locator.boundingBox())!;
    expect(at.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width + 1);
  };
  await inFrame(body.getByText("only the session keeper retries"));
  const composer = body.getByPlaceholder("Message Scout");
  await inFrame(composer);
  await composer.fill("Which caller retries twice?");
  await expect(composer).toHaveValue("Which caller retries twice?");
  await inFrame(moreOf(page, "scout"));
  // Too narrow for the flip: the ⋯ names the other view instead.
  await expect(flipOf(page, "scout")).toHaveCount(0);
  await withMenu(page, "scout", async () => {
    await expect(otherRow(page)).toHaveAttribute("data-agent-view-row", "cli");
  });

  // The chat's Dev | Party rooms switch to the room, inside the frame.
  const rooms = body.getByTestId("chat-overlay-rooms");
  await inFrame(rooms);
  await rooms.getByRole("radio", { name: "Party" }).click();
  await expect(rooms.getByRole("radio", { name: "Party" })).toHaveAttribute("aria-checked", "true");
  await inFrame(rooms);

  // Nothing in the tile scrolls sideways, and its tab bar fits its width.
  expect(await sidewaysScrolls(page, "scout")).toEqual([]);
  const bar = frame.getByTestId("tile-tab-bar");
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(bar.getByRole("button", { name: /^(Summary|Editor|Diff)$/ })).toHaveCount(0);
});

test("an agent's chat is as wide as its tile group at every width, tall or short @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openWorld(page, 1, { width: 2200, height: 950 });
  const target = { beside: CONTENT_WS, axis: "row", side: "after" };
  expect(await openAgent(page, "scout", target)).toEqual({
    status: "opened",
    key: keyOf("scout"),
  });
  await writeLayout(page, TEAM_KEY, split("row", [leaf(CONTENT_WS), leaf(keyOf("scout"))]));
  const body = tile(page, "scout");
  const chat = body.getByTestId("chat-overlay");
  await expect(chat).toBeVisible();

  // Tall, then under the short-tile threshold, where the pins once took a column of their own.
  for (const [height, shape] of [
    [950, /^(tall|medium)$/],
    [400, /^short$/],
  ] as const) {
    await page.setViewportSize({ width: 2200, height });
    for (const width of [420, 800, 1280, 1600]) {
      await test.step(`${width} px wide, ${height} px window`, async () => {
        const row = (await page.locator("[data-tile-host]").boundingBox())!;
        const share = (width / row.width) * 100;
        await page.evaluate(
          ([module, teamKey, sizes]) =>
            import(/* @vite-ignore */ module).then(({ useViewerStore }) =>
              useViewerStore.getState().setForegroundNodeSizes(teamKey, [], sizes),
            ),
          [STORE, TEAM_KEY, [100 - share, share]] as const,
        );
        await expect
          .poll(async () => Math.abs((await body.boundingBox())!.width - width))
          .toBeLessThanOrEqual(4);
        await expect(chat).toHaveAttribute("data-height", shape);
        // The thread and the composer under it, which is what the person reads and types in.
        const group = (await body.boundingBox())!;
        for (const part of [".ibx-ov-chat", ".ibx-msgs", ".ibx-comp"]) {
          const at = (await chat.locator(part).first().boundingBox())!;
          expect(Math.abs(at.width - group.width), `${part} width`).toBeLessThanOrEqual(2);
          expect(Math.abs(at.x - group.x), `${part} left edge`).toBeLessThanOrEqual(2);
        }
      });
    }
  }
});
