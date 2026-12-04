// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { expect, test, type Frame, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { evaluateRetried } from "./fixtures/evaluate";
import {
  STORES,
  docKey,
  docPath,
  focusedCell,
  longMarkdown,
  serveFiles,
  shownFrame,
  tabsOfCell,
} from "./fixtures/file-tiles";
import { probeCounts, watchProbeLoads, writeProbe } from "./fixtures/probe";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Live dashboards in tiles, in the app with tiles on (`?tiles=on`). Each is the probe page
 * (`fixtures/probe-dashboard.html`) written into the mock's pane store and opened by its
 * `dashboard:team:` key, so it runs with the app's bridge: several at once each answer through
 * `window.codesense` and each hears the host's pushed events; a page's `openFile` opens the file
 * as a tab of the tiles; and with more hidden than the keep-alive cap holds, the oldest hidden
 * ones are marked unloaded and one shown again says it reloaded and answers again.
 */

const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;
const frameOf = (id: string) => `iframe[src*="/${id}.html"]`;

type BusWindow = Window & {
  __emitTauri: (event: string, payload: unknown) => void;
};

/**
 * Before the page loads: keeps each `plugin:event|listen` handler by event name, so the spec
 * can emit an event as the host does (`__emitTauri`), and answers `bridge_resolve_open_target`
 * with `openTarget` when given (the mock's context world holds no team files).
 */
async function captureBus(page: Page, openTarget?: { path: string; org: string; team: string }) {
  await page.addInitScript((openTarget) => {
    type Internals = {
      invoke: (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;
      runCallback: (id: number, payload: unknown) => void;
    };
    const handlers = new Map<string, number[]>();
    let inner: Internals | undefined;
    (window as unknown as BusWindow).__emitTauri = (event, payload) => {
      for (const handler of handlers.get(event) ?? [])
        inner?.runCallback(handler, { event, id: handler, payload });
    };
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => inner,
      set: (value: Internals) => {
        const invoke = value.invoke.bind(value);
        value.invoke = (cmd, args, options) => {
          if (cmd === "plugin:event|listen" && typeof args?.event === "string")
            handlers.set(args.event, [...(handlers.get(args.event) ?? []), Number(args.handler)]);
          if (cmd === "bridge_resolve_open_target" && openTarget)
            return Promise.resolve(openTarget);
          return invoke(cmd, args, options);
        };
        inner = value;
      },
    });
  }, openTarget ?? null);
}

/** The app on `ids`' probes, each written to the pane store first, with the team's layout held. */
async function openDashboards(page: Page, ids: string[]) {
  await watchProbeLoads(page);
  for (const id of ids) await writeProbe(page, TEAM, id);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
}

/** The probe `id` has loaded once in its frame. */
const loaded = (page: Page, id: string) =>
  expect(page.frameLocator(frameOf(id)).locator("#in-frame")).toHaveText("1", { timeout: 30_000 });

/** The probe `id`'s frame. */
function frame(page: Page, id: string): Frame {
  const found = page.frames().find((f) => f.url().includes(`/${id}.html`));
  expect(found, id).toBeDefined();
  return found!;
}

/** What `window.codesense.sessions()` answers in the probe `id`, or the error it raises. */
const askSessions = (page: Page, id: string) =>
  frame(page, id).evaluate(async () => {
    const bridge = (window as unknown as { codesense?: { sessions: () => Promise<unknown> } })
      .codesense;
    if (!bridge) return "no bridge";
    return bridge.sessions().then(
      (rows) => (Array.isArray(rows) ? "rows" : typeof rows),
      (error: Error) => `error: ${error.message}`,
    );
  });

/** The types of the host messages the probe `id` received. */
const receivedTypes = async (page: Page, id: string) =>
  (await probeCounts(page, id)).received.map((m) => (m.data as { type?: string } | null)?.type);

/** Adds `key` to `cell` as its shown tab, as an open into a focused tile does. A tab already
 *  there is only shown, so a retried call adds it once. */
const addTab = (page: Page, cell: string, key: string) =>
  evaluateRetried(
    page,
    async ([cells, teamKey, cell, key]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ cells);
      type Tabs = { keys: string[]; active: string };
      useTileCellTabs.getState().update(teamKey, (byCell: Map<string, Tabs>) => {
        const tabs = byCell.get(cell) ?? { keys: [cell], active: cell };
        const keys = tabs.keys.includes(key) ? tabs.keys : [...tabs.keys, key];
        return new Map(byCell).set(cell, { keys, active: key });
      });
    },
    [STORES.cells, TEAM_KEY, cell, key] as const,
  );

test("two dashboards in tiles each answer through the bridge and hear pushed events @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const run = randomUUID().slice(0, 8);
  const [a, b] = ["a", "b"].map((n) => `board-${run}-${n}`);
  await captureBus(page);
  await openDashboards(page, [a, b]);
  await writeLayout(page, TEAM_KEY, split("row", [leaf(dashboardKey(a)), leaf(dashboardKey(b))]));
  await loaded(page, a);
  await loaded(page, b);

  expect(await askSessions(page, a)).toBe("rows");
  expect(await askSessions(page, b)).toBe("rows");

  await page.evaluate(
    ([org, team]) => {
      const bus = window as unknown as BusWindow;
      bus.__emitTauri("agent-inbox-changed", { team: { org, team }, messageIds: [7] });
      bus.__emitTauri("mcp:agent-message", { sessionId: "s1" });
    },
    [ORG, TEAM] as const,
  );
  for (const id of [a, b]) {
    await expect
      .poll(() => receivedTypes(page, id))
      .toEqual(
        expect.arrayContaining(["codesense:inbox-changed", "codesense:agent-activity-changed"]),
      );
  }
});

test("a dashboard's openFile opens the file as a tab of the tiles, focused @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const run = randomUUID().slice(0, 8);
  const [a, b] = ["a", "b"].map((n) => `board-${run}-${n}`);
  const GUIDE = docKey("guide.md");
  await captureBus(page, { path: docPath("guide.md"), org: ORG, team: TEAM });
  await openDashboards(page, [a, b]);
  await serveFiles(page, { "guide.md": longMarkdown("Guide", "lanterns", 10) });
  await writeLayout(page, TEAM_KEY, split("row", [leaf(dashboardKey(a)), leaf(dashboardKey(b))]));
  await loaded(page, a);
  await loaded(page, b);

  // The page's own open, as a link it handles would ask for.
  const opened = await frame(page, a).evaluate(() =>
    (
      window as unknown as { codesense: { openFile: (a: { path: string }) => Promise<unknown> } }
    ).codesense.openFile({ path: "guide.md" }),
  );
  expect(opened).toMatchObject({ path: docPath("guide.md"), org: ORG, team: TEAM });
  const cell = dashboardKey(a);
  await expect.poll(() => tabsOfCell(page, cell)).toEqual({ keys: [cell, GUIDE], active: GUIDE });
  await expect.poll(() => focusedCell(page)).toBe(cell);
  await expect(shownFrame(page, cell).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
});

test("hidden dashboards past the keep-alive cap are marked unloaded, and one shown reloads and answers @p0", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const run = randomUUID().slice(0, 8);
  // One shown and fifteen hidden in one tile: the cap keeps ten hidden.
  const ids = Array.from({ length: 16 }, (_, i) => `board-${run}-${i}`);
  await captureBus(page);
  await openDashboards(page, ids);
  // The right bar's pins stay mounted, hidden, and count toward the cap: with none, only the
  // dashboards count.
  await evaluateRetried(
    page,
    async (module) => {
      const { usePinnedEdge } = await import(/* @vite-ignore */ module);
      usePinnedEdge.setState({ pins: [], open: null });
    },
    "/src/features/shell/lib/pinned-edge-store.ts",
  );
  const cell = dashboardKey(ids[0]);
  await writeLayout(page, TEAM_KEY, leaf(cell));
  await loaded(page, ids[0]);
  for (const id of ids.slice(1)) {
    await addTab(page, cell, dashboardKey(id));
    await loaded(page, id);
  }

  // The tab bar draws a measuring copy of each tab, so the marks are counted by their labels.
  const unloaded = async () =>
    [
      ...new Set(
        await page
          .locator('[role="tab"][aria-label*="unloaded to save memory"]')
          .evaluateAll((tabs) => tabs.map((t) => t.getAttribute("aria-label"))),
      ),
    ].sort();
  const marked = (n: number) => `${ids[n]} · ${TEAM} · unloaded to save memory`;
  // Ten hidden bodies stay; the five least recently shown go, never the newest or the shown one.
  const hiddenBodies = () => page.locator('[data-tile-body][data-tile-shown="false"]').count();
  await expect.poll(hiddenBodies).toBe(10);
  await expect.poll(unloaded).toEqual([0, 1, 2, 3, 4].map(marked).sort());

  // Showing one says it reloaded, and its bridge answers again.
  await shownFrame(page, cell)
    .getByRole("tab", { name: marked(2) })
    .click();
  await expect(
    page.getByText(`Reloaded ${ids[2]}: it was unloaded while hidden, to save memory.`).first(),
  ).toBeVisible();
  await loaded(page, ids[2]);
  expect(await askSessions(page, ids[2])).toBe("rows");
  await expect.poll(unloaded).not.toContain(marked(2));
});
