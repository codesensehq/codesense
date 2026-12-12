// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { holdLayout } from "./fixtures/app-layout";
import { evaluateRetried, type Answers } from "./fixtures/evaluate";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

/**
 * From the app's first paint, through the start's landing on the Foreman workspace, agents opening
 * in tiles beside it and a story's workspace opening,
 * every frame shows something: each shown tile's body area its content, its last frame, its
 * skeleton or an agent's "Reconnecting…" or "Resuming", and never an empty window. A story lead
 * the session list has no row for yet says "Resuming" on every frame. Frames are
 * sampled on every animation frame from the app's first paint (the page shell before it is the
 * browser's).
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
/** The Foreman workspace a start lands on, from the file the app reads its id from. */
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;
const NOTES = "notes:scratch";
const WORKERS = ["scout", "lark"] as const;
const keyOf = (name: string) => `agent:${ORG}:default/${name}`;
const STORY = "431";
const STORY_WS = `story:${STORY}`;
// The story's lead, from the open's own session rows: the app's session list has no row for it
// yet, as for a lead just launched.
const STORY_LEAD = "agent:acme:delivery/story-431";

interface Sample {
  emptyWindow: boolean;
  blank: string[];
  shown: string[];
  resuming: string[];
}
type Sampled = Window & { __loadFrames: Sample[] };

/**
 * Samples every animation frame into `window.__loadFrames`, and writes `start` to the team's
 * layout file as the mock's groups store comes up, so the app's first read shows it.
 */
async function sampleFrames(page: Page, start: SavedNode) {
  await page.addInitScript(
    ([teamKey, start]) => {
      const frames: Sample[] = [];
      Object.assign(window, { __loadFrames: frames });
      let groups: { write(teamKey: string, root: unknown): void } | undefined;
      Object.defineProperty(window, "__mockGroups", {
        configurable: true,
        get: () => groups,
        set: (value) => {
          groups = value;
          value.write(teamKey, start);
        },
      });
      const paints = (el: Element) =>
        !!el.querySelector(
          "[data-tile-skeleton],[role=status],iframe,canvas,.xterm,textarea,button,input",
        ) || (el.textContent ?? "").trim() !== "";
      /** A tile paints its loading form, or its body area (under its bar) paints. */
      const tilePaints = (tile: Element) => {
        if (tile.querySelector("[data-tile-loading]")) return true;
        const area =
          tile.querySelector(
            "[data-tile-frame] > [role=tabpanel], [data-tile-frame] > [role=region]",
          ) ?? tile.querySelector("[data-tile-content]");
        return !!area && paints(area);
      };
      const tick = () => {
        const root = document.getElementById("root");
        if (root && root.childElementCount > 0) {
          const tiles = [
            ...document.querySelectorAll<HTMLElement>('[data-tile-body][data-tile-shown="true"]'),
          ].filter((el) => {
            const box = el.getBoundingClientRect();
            return box.width > 0 && box.height > 0 && getComputedStyle(el).display !== "none";
          });
          frames.push({
            emptyWindow: !paints(root),
            blank: tiles.filter((el) => !tilePaints(el)).map((el) => el.dataset.tileBody!),
            shown: tiles.map((el) => el.dataset.tileBody!),
            resuming: tiles
              .filter((el) => el.querySelector('[data-agent-resume="resuming"]'))
              .map((el) => el.dataset.tileBody!),
          });
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [TEAM_KEY, start] as const,
  );
}

const frames = (page: Page) => page.evaluate(() => (window as unknown as Sampled).__loadFrames);
const clearFrames = (page: Page) =>
  page.evaluate(() => void ((window as unknown as Sampled).__loadFrames.length = 0));

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

async function start(page: Page, url: string, tree: SavedNode) {
  await page.setViewportSize({ width: 2200, height: 950 });
  await sampleFrames(page, tree);
  await page.goto(url);
  await expect.poll(() => viewerLoaded(page), { timeout: 20_000 }).toBe(true);
}

/** `openTerminalInTile` for the worker `name`, as a Move to ▸ or a drop calls it. The page keeps
 *  each call's answer by its id, claimed before the first await, so a retried call answers as its
 *  first run did even while that run is still pending. */
const openAgent = (page: Page, name: string, target: Record<string, unknown>) =>
  evaluateRetried(
    page,
    ([org, teamKey, name, target, call]) => {
      const answers = ((window as unknown as Answers).__openAnswers ??= {});
      return (answers[call] ??= (async () => {
        const tiles = "/src/features/viewer/lib/tile-terminals.ts";
        const sessions = "/src/features/inbox/hooks/use-inbox-sessions.ts";
        const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
        const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
        const ref = { kind: "agent", org, team: "default", name };
        const rows = useInboxSessionsStore.getState().sessions;
        return openTerminalInTile(teamKey, ref, target, rows);
      })()) as Promise<{ status: string }>;
    },
    [ORG, TEAM_KEY, name, target, randomUUID()] as const,
  );

function expectNoEmptyFrame(samples: Sample[]) {
  expect(samples.length).toBeGreaterThan(0);
  expect(samples.filter((s) => s.emptyWindow)).toEqual([]);
  expect([...new Set(samples.flatMap((s) => s.blank))]).toEqual([]);
}

test("app start and agents opening in tiles: no frame with an empty window or a blank tile @p0", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await start(page, "/?agents=team&tiles=on&worker=2", split("row", [leaf(NOTES)]));
  // The start lands on the Foreman workspace; full screen, the agents open beside it.
  await expect
    .poll(() =>
      page.evaluate(
        (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
        TEAM_KEY,
      ),
    )
    .toBe(FOREMAN);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  const [a, b] = WORKERS;
  expect(await openAgent(page, a, { beside: FOREMAN, axis: "row", side: "after" })).toEqual(
    expect.objectContaining({ status: "opened" }),
  );
  expect(await openAgent(page, b, { beside: keyOf(a), axis: "row", side: "after" })).toEqual(
    expect.objectContaining({ status: "opened" }),
  );
  for (const name of WORKERS) {
    const body = page.locator(`[data-tile-body="${keyOf(name)}"]`);
    await expect(body.locator("[data-session-id]").first()).toBeVisible();
    // Attached: neither label nor loading form stays.
    await expect(body.locator("[data-agent-resume]")).toHaveCount(0);
    await expect(body.locator("[data-tile-loading]")).toHaveCount(0);
  }
  const samples = await frames(page);
  expectNoEmptyFrame(samples);
  for (const name of WORKERS) {
    expect(samples.some((s) => s.shown.includes(keyOf(name)))).toBe(true);
  }
});

test("workspace open: every frame of the open shows each tile, none blank @p0", async ({
  page,
}) => {
  await start(page, "/?agents=team&tiles=on", split("row", [leaf(NOTES)]));
  await holdLayout(page, TEAM_KEY);
  await clearFrames(page);
  const laidOut = await page.evaluate(
    async ([teamKey, story, storyWs]) => {
      const ws = await import(/* @vite-ignore */ "/src/features/viewer/lib/story-workspace.ts");
      const day = "/src/features/viewer/lib/story-workspace.test-util.ts";
      const { sampleDayRows } = await import(/* @vite-ignore */ day);
      const useViewerStore = window.__stores!.useViewerStore;
      const viewer = "/src/shared/stores/viewer-store.ts";
      const { selectForegroundTileRoot } = await import(/* @vite-ignore */ viewer);
      const [org, team] = teamKey.split(":");
      const open = await ws.openStoryWorkspace(story, {
        resolveTeam: async () => ({ org, team }),
        ensureOpen: async () => storyWs,
        tree: (tk: string) => selectForegroundTileRoot(useViewerStore.getState(), tk),
        saved: async () => null,
        sessions: () => sampleDayRows(),
        commit: (tk: string, next: unknown) =>
          useViewerStore
            .getState()
            .commitForegroundTileTree(tk, next as never, { gesture: "tile.open" }),
      });
      return open ? (open.laidOut ?? "nothing") : "not opened";
    },
    [TEAM_KEY, STORY, STORY_WS] as const,
  );
  expect(laidOut).not.toBe("not opened");
  await expect(page.locator(`[data-tile-body="story-page:${STORY}"]`)).toBeVisible();
  // A second of frames after the open lands.
  await page.waitForTimeout(1000);
  const samples = await frames(page);
  expectNoEmptyFrame(samples);
  expect(samples.some((s) => s.shown.includes(`story-page:${STORY}`))).toBe(true);
  // The lead's tile says Resuming on every frame it shows.
  const lead = samples.filter((s) => s.shown.includes(STORY_LEAD));
  expect(lead.length).toBeGreaterThan(0);
  expect(lead.filter((s) => !s.resuming.includes(STORY_LEAD))).toEqual([]);
});
