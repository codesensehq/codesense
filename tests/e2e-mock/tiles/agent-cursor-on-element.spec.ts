// SPDX-License-Identifier: MIT
// An agent's cursor on the element it acts on, in the app, through the real tile driver in a tile's
// frame: the outline stays on the element as the tile scrolls; the pointer's tip lands on the
// element's centre (a checkbox in a scrolled tile drawn at 125 %); a click reads as a person's
// (the cursor arrives, the press shows at the tip, then the box ticks); the cursor follows its
// element while the window and the split change mid-action; and an agent whose tile is hidden
// behind an expanded group draws no cursor over that group.
import fs from "node:fs";
import { randomUUID } from "node:crypto";

import { expect, test, type Frame, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;
const BRIDGE = "/src/shared/hooks/use-app-action-bridge.ts";
const HOST = "/src/features/dashboard/lib/tile-driver/host-driver.ts";
const PRESENCE = "/src/features/presence/lib/presence-store.ts";
const ROSTER = "/src/features/viewer/lib/agent-list-projection.ts";
const CONTROL = "/src/features/presence/lib/presence-control.ts";
const EXPAND = "/src/shared/stores/tile-expand.ts";
const KIT = /^tile-driver\.js$/;
const MIRA = { agent: "Mira", session: "cursor-mira", handle: "team/mira" };
const BO = { agent: "Bo", session: "cursor-bo", handle: "team/bo" };

/** A long page: a field and a checkbox far below the fold, so reaching them scrolls the tile. */
const LONG = `<!doctype html><html><head><meta charset="utf-8">
<script src="/kit/v1/tile-driver.js"></script>
<style>body{margin:0;font:14px system-ui}main{padding:16px}.gap{height:1400px}
input[type=text]{width:260px;height:28px}</style></head><body><main>
<h1>Launch checklist</h1><div class="gap"></div>
<label><input type="checkbox" id="ship"> Ship it</label>
<p><input type="text" id="note" aria-label="Note"></p><div class="gap"></div>
</main><script>
document.getElementById("ship").addEventListener("change", () => { window.__changedAt = Date.now(); });
window.codesense?.ready?.();
</script></body></html>`;
const PLAIN = `<!doctype html><html><head><meta charset="utf-8"><script src="/kit/v1/tile-driver.js"></script></head><body><h1>Other group</h1><script>window.codesense?.ready?.();</script></body></html>`;

async function openTiles(page: Page) {
  const run = randomUUID().slice(0, 8);
  const drive = `cursor-${run}-drive`;
  const other = `cursor-${run}-other`;
  for (const [id, html] of [
    [drive, LONG],
    [other, PLAIN],
  ] as const) {
    const put = await page.request.put(`/__mock-panes/${TEAM}/${id}`, { data: html });
    expect(put.status()).toBe(204);
  }
  await page.route("**/kit/v1/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice("/kit/v1/".length);
    if (!KIT.test(name)) return route.continue();
    const file = name === "tile-driver.js" ? "tile-driver.min.js" : name;
    await route.fulfill({
      contentType: name.endsWith("css") ? "text/css" : "text/javascript",
      body: fs.readFileSync(`src-tauri/src/http/routes/dashboard_kit/${file}`),
    });
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  const A = dashboardKey(drive);
  const B = dashboardKey(other);
  await setLayout(page, split("row", [leaf(A), leaf(B)]));
  await expect(page.locator(`[data-tile-body="${A}"]`)).toHaveAttribute("data-tile-shown", "true");
  await expect(page.locator(`[data-tile-body="${B}"]`)).toHaveAttribute("data-tile-shown", "true");
  await forwardActionEvents(page);
  await listAgents(page);
  const frameA = await frameIdOf(page, A);
  const frameB = await frameIdOf(page, B);
  const frame = await pageFrame(page, drive);
  return { A, B, frameA, frameB, frame };
}

async function setLayout(page: Page, root: SavedNode) {
  await page.evaluate(
    async ([teamKey, root]) => {
      const viewer = await import(/* @vite-ignore */ "/src/shared/stores/viewer-store.ts");
      const tree = await import(/* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts");
      const layout = viewer.defaultForegroundLayout({
        preset: "custom",
        root: tree.parseMosaicNode(root),
      });
      window.__stores!.useViewerStore.setState((s) => ({
        trayMode: { ...s.trayMode, [teamKey]: "flat" },
        foregroundLayout: { ...s.foregroundLayout, [teamKey]: layout },
      }));
    },
    [TEAM_KEY, root] as const,
  );
}

/** The mock has no Rust to echo the window's own `app:action-event`: the driver's steps go
 *  straight into presence, as the event would carry them. */
async function forwardActionEvents(page: Page) {
  await page.evaluate(async (path) => {
    const { usePresenceStore } = await import(/* @vite-ignore */ path);
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    internals.invoke = (cmd: string, args: any, options: unknown) => {
      if (cmd === "plugin:event|emit" && args?.event === "app:action-event") {
        usePresenceStore.getState().apply(args.payload);
        return Promise.resolve();
      }
      return invoke(cmd, args, options);
    };
  }, PRESENCE);
}

/** Mira's and Bo's running sessions, as the roster lists them. */
async function listAgents(page: Page) {
  await page.evaluate(
    async ([path, agents]) => {
      const { useAgentListProjectionStore } = await import(/* @vite-ignore */ path);
      useAgentListProjectionStore.setState({
        sessions: agents.map((a) => ({
          handle: a.handle,
          sessionId: a.session,
          displayName: a.agent,
          effectiveStatus: "running",
          avatar: null,
          agentRevision: null,
          needsYouKind: null,
          launcher: null,
          startedWith: "Run the launch checklist",
          alive: true,
        })),
      });
    },
    [ROSTER, [MIRA, BO]] as const,
  );
  // The person lets them use their apps: only a present agent draws a cursor.
  await page.evaluate(
    async ([path, agents]) => {
      const { applyPresentSnapshot } = await import(/* @vite-ignore */ path);
      applyPresentSnapshot({
        byRole: Object.fromEntries(
          agents.map((a) => [a.handle, { present: true, hidden: false }]),
        ),
      });
    },
    [CONTROL, [MIRA, BO]] as const,
  );
}

async function frameIdOf(page: Page, tile: string): Promise<string> {
  const facts = await page.evaluate(
    async ([bridge, driver, tile]) => {
      const { runAppActionRequest } = await import(/* @vite-ignore */ bridge);
      await import(/* @vite-ignore */ driver);
      let answer: any;
      await runAppActionRequest(
        { requestId: "spec", tile, kind: "host", op: { kind: "describe" } },
        async (_: string, ok: boolean, error: string | null, result: unknown) => {
          answer = ok ? result : { error };
        },
      );
      return answer;
    },
    [BRIDGE, HOST, tile] as const,
  );
  expect(facts).toMatchObject({ frameId: expect.any(String) });
  return facts.frameId as string;
}

async function pageFrame(page: Page, id: string): Promise<Frame> {
  await expect.poll(() => page.frames().some((f) => f.url().includes(id))).toBe(true);
  const frame = page.frames().find((f) => f.url().includes(id))!;
  await frame.waitForFunction(() => (window as any).__codesenseDriver === true);
  return frame;
}

/** Runs a driver op in `frameId` as `agent` would, with its event (for presence and its cursor). */
function drive(page: Page, frameId: string, agent: typeof MIRA, op: Record<string, unknown>) {
  return page.evaluate(
    async ([bridge, frameId, agent, op]) => {
      const { runAppActionRequest } = await import(/* @vite-ignore */ bridge);
      const event = {
        kind: "view-action",
        phase: "started",
        tile: frameId,
        app: null,
        what: op.action ?? op.kind,
        why: "Working through the checklist",
        by: { agent: agent.agent, session: agent.session },
        target: { ref: op.ref },
        at: Date.now(),
      };
      let answer: any;
      await runAppActionRequest(
        { requestId: "spec", frameId, kind: "drive", op: { ...op, event } },
        async (_: string, ok: boolean, error: string | null, result: unknown) => {
          answer = ok ? result : { error };
        },
      );
      return answer;
    },
    [BRIDGE, frameId, agent, op] as const,
  );
}

type Node = { ref: string; role: string; name?: string; children?: Node[] };
const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
async function refOf(page: Page, frameId: string, role: string, name: string) {
  const read = await drive(page, frameId, MIRA, { kind: "snapshot" });
  const node = flat(read.elements ?? []).find((n) => n.role === role && n.name === name);
  expect(node, `${role} ${name}`).toBeTruthy();
  return node!.ref;
}

/** `selector`'s centre in the frame, in the window's coordinates (the frame's place, border and
 *  scale counted). */
async function centreInWindow(page: Page, frame: Frame, selector: string) {
  const inner = await frame.evaluate((selector) => {
    const r = document.querySelector(selector)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
  return page.evaluate(
    ([url, inner]) => {
      const iframe = [...document.querySelectorAll("iframe")].find((f) => f.src.includes(url))!;
      const r = iframe.getBoundingClientRect();
      const sx = iframe.offsetWidth ? r.width / iframe.offsetWidth : 1;
      const sy = iframe.offsetHeight ? r.height / iframe.offsetHeight : 1;
      return {
        x: r.left + iframe.clientLeft * sx + inner.x * sx,
        y: r.top + iframe.clientTop * sy + inner.y * sy,
      };
    },
    [new URL(frame.url()).pathname, inner] as const,
  );
}

/** Where the pointer's tip is drawn: its path's tip is at (1, 1) in its 14 × 18 box. */
const tipOf = (page: Page, session: string) =>
  page.evaluate((session) => {
    const svg = document.querySelector(`[data-agent-cursor="${session}"] .cs-agent-pointer`);
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    return { x: r.left + (1 * r.width) / 14, y: r.top + (1 * r.height) / 18 };
  }, session);

const near = (a: { x: number; y: number } | null, b: { x: number; y: number }, px = 1) =>
  !!a && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px;

test.beforeEach(({ page }) => skipForemanLanding(page));

test("the outline stays on its element while the tile scrolls @p1", async ({ page }) => {
  const { frameA, frame } = await openTiles(page);
  const note = await refOf(page, frameA, "textbox", "Note");
  const shown = await drive(page, frameA, MIRA, { kind: "act", action: "show", ref: note });
  expect(shown).toMatchObject({ status: "ok" });
  // The outline fades over 1.5 s: while it shows, the page scrolls under it, both ways.
  for (const by of [140, -260]) {
    await frame.evaluate((by) => window.scrollBy(0, by), by);
    await frame.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    const { outline, field } = await frame.evaluate(() => {
      const box = document.querySelector("[data-cs-agent-overlay]")!.getBoundingClientRect();
      const el = document.querySelector("#note")!.getBoundingClientRect();
      return {
        outline: { x: box.left + 3, y: box.top + 3, w: box.width - 6, h: box.height - 6 },
        field: { x: el.left, y: el.top, w: el.width, h: el.height },
      };
    });
    for (const k of ["x", "y", "w", "h"] as const)
      expect(Math.abs(outline[k] - field[k])).toBeLessThanOrEqual(1);
  }
});

test("a click reads as a person's: arrive, press at the tip, then the box ticks @p1", async ({
  page,
}) => {
  const { A, frameA, frame } = await openTiles(page);
  // The tile is drawn at 125 %, and its page is scrolled before the agent starts.
  await page.evaluate((key) => {
    const iframe = document.querySelector<HTMLIFrameElement>(`[data-tile-body="${key}"] iframe`)!;
    iframe.style.transformOrigin = "0 0";
    iframe.style.transform = "scale(1.25)";
  }, A);
  await frame.evaluate(() => window.scrollTo(0, 600));
  const ship = await refOf(page, frameA, "checkbox", "Ship it");
  // Every frame: where the tip is, and when the press shows.
  await page.evaluate((session) => {
    type Point = { x: number; y: number };
    const log: Array<{ t: number; tip: Point | null; ring: Point | null }> = [];
    (window as any).__cursorLog = log;
    const tick = () => {
      const cursor = document.querySelector(`[data-agent-cursor="${session}"]`);
      const r = cursor?.querySelector(".cs-agent-pointer")?.getBoundingClientRect();
      const ring = cursor?.querySelector("[data-agent-press]")?.getBoundingClientRect();
      log.push({
        t: Date.now(),
        tip: r ? { x: r.left + r.width / 14, y: r.top + r.height / 18 } : null,
        ring: ring ? { x: ring.left + ring.width / 2, y: ring.top + ring.height / 2 } : null,
      });
      if (log.length < 2_000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, MIRA.session);
  const clicked = await drive(page, frameA, MIRA, { kind: "act", action: "click", ref: ship });
  expect(clicked).toMatchObject({ status: "ok" });
  expect(
    await frame.evaluate(() => (document.querySelector("#ship") as HTMLInputElement).checked),
  ).toBe(true);
  const centre = await centreInWindow(page, frame, "#ship");
  // The tip is on the checkbox's centre, to a pixel.
  const tip = await tipOf(page, MIRA.session);
  expect(near(tip, centre), JSON.stringify({ tip, centre })).toBe(true);
  const log = (await page.evaluate(() => (window as any).__cursorLog)) as Array<{
    t: number;
    tip: { x: number; y: number } | null;
    ring: { x: number; y: number } | null;
  }>;
  // The ring grows from that same pixel.
  const pressed = log.find((e) => e.ring);
  expect(near(pressed?.ring ?? null, centre), JSON.stringify(pressed)).toBe(true);
  // The order: arrived on the centre, then the press, then the page's change.
  const changedAt = (await frame.evaluate(() => (window as any).__changedAt)) as number;
  const arrivedAt = log.find((e) => near(e.tip, centre))?.t;
  const pressedAt = pressed?.t;
  expect(arrivedAt).toBeDefined();
  expect(pressedAt).toBeDefined();
  expect(arrivedAt!).toBeLessThanOrEqual(pressedAt!);
  expect(pressedAt!).toBeLessThanOrEqual(changedAt);
});

test("the cursor stays on its element while the window and the split change mid-action @p1", async ({
  page,
}) => {
  const { A, B, frameA, frame } = await openTiles(page);
  const note = await refOf(page, frameA, "textbox", "Note");
  // A long note at a person's pace: the layout changes while it is typed.
  const typing = drive(page, frameA, MIRA, {
    kind: "act",
    action: "type",
    ref: note,
    text: "Ship the launch notes once the checklist is green, then tell the team in the channel.",
  });
  const onField = async () =>
    near(await tipOf(page, MIRA.session), await centreInWindow(page, frame, "#note"));
  await expect.poll(onField, { timeout: 5_000 }).toBe(true);
  // The split is resized: the tile grows to two thirds.
  await setLayout(page, { ...split("row", [leaf(A), leaf(B)]), sizes: [66, 34] });
  await expect.poll(onField, { timeout: 2_000 }).toBe(true);
  // The window shrinks.
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect.poll(onField, { timeout: 2_000 }).toBe(true);
  // The group moves: it is now on the right.
  await setLayout(page, split("row", [leaf(B), leaf(A)]));
  await expect.poll(onField, { timeout: 2_000 }).toBe(true);
  // The action itself never fails for the move.
  expect(await typing).toMatchObject({ status: "ok" });
});

test("an agent whose tile is behind an expanded group draws no cursor over it @p1", async ({
  page,
}) => {
  const { A, B, frameA, frameB } = await openTiles(page);
  // Bo acts in the other group; Mira's last target is there too.
  const heading = await refOf(page, frameB, "heading", "Other group");
  expect(
    await drive(page, frameB, BO, { kind: "act", action: "show", ref: heading }),
  ).toMatchObject({
    status: "ok",
  });
  expect(
    await drive(page, frameB, MIRA, { kind: "act", action: "hover", ref: heading }),
  ).toMatchObject({
    status: "ok",
  });
  await expect(page.locator(`[data-agent-cursor="${BO.session}"]`)).toHaveCount(1);
  // The drive group expands over the other.
  await page.evaluate(
    async ([path, teamKey, cell]) =>
      (await import(/* @vite-ignore */ path)).useTileExpand.getState().toggle(teamKey, cell),
    [EXPAND, TEAM_KEY, A] as const,
  );
  await expect(page.locator(`[data-tile-body="${B}"]`)).toHaveAttribute("data-tile-shown", "false");
  const expanded = await page
    .locator(`[data-tile-body="${A}"] [data-tile-frame]`)
    .first()
    .boundingBox();
  const inside = async (session: string) => {
    const tip = await tipOf(page, session);
    return (
      !!tip &&
      tip.x >= expanded!.x &&
      tip.x <= expanded!.x + expanded!.width &&
      tip.y >= expanded!.y &&
      tip.y <= expanded!.y + expanded!.height
    );
  };
  for (const agent of [BO, MIRA]) {
    await expect.poll(() => inside(agent.session)).toBe(false);
    await expect(page.locator(`[data-agent-cursor="${agent.session}"]`)).toHaveCount(0);
  }
  // Restored: Bo's cursor is back on its target.
  await page.evaluate(
    async ([path, teamKey]) =>
      (await import(/* @vite-ignore */ path)).useTileExpand.getState().restore(teamKey),
    [EXPAND, TEAM_KEY] as const,
  );
  void frameA;
  await expect(page.locator(`[data-agent-cursor="${BO.session}"]`)).toHaveCount(1);
});

test("a docked chat stays still while the cursor works, tethered to its tip @p1", async ({
  page,
}, info) => {
  const { frameA } = await openTiles(page);
  const heading = await refOf(page, frameA, "heading", "Launch checklist");
  const ship = await refOf(page, frameA, "checkbox", "Ship it");
  expect(
    await drive(page, frameA, MIRA, { kind: "act", action: "hover", ref: heading }),
  ).toMatchObject({
    status: "ok",
  });
  // The person opens Mira's chat beside the cursor, as a click on its bubble does.
  await page.evaluate(
    async ([path, session]) => {
      const pointer = document
        .querySelector(`[data-agent-cursor="${session}"] .cs-agent-pointer`)!
        .getBoundingClientRect();
      (await import(/* @vite-ignore */ path)).openCursorChat(
        session,
        { x: pointer.left + 1, y: pointer.top + 1 },
        "cursor",
      );
    },
    ["/src/features/presence/lib/cursor-chat-open.ts", MIRA.session] as const,
  );
  const chat = page.locator(`[data-cursor-chat="${MIRA.session}"][data-open]`);
  await expect(chat).toBeVisible();
  const docked = await chat.boundingBox();
  // Mira works on: the chat stays, the tether follows the cursor's tip.
  expect(
    await drive(page, frameA, MIRA, { kind: "act", action: "click", ref: ship }),
  ).toMatchObject({
    status: "ok",
  });
  expect(await chat.boundingBox()).toEqual(docked);
  const ends = async () =>
    page.evaluate((session) => {
      const line = document.querySelector(`[data-chat-tether="${session}"] line`)!;
      const p = document
        .querySelector(`[data-agent-cursor="${session}"] .cs-agent-pointer`)!
        .getBoundingClientRect();
      return {
        visible: getComputedStyle(line).visibility === "visible",
        end: { x: Number(line.getAttribute("x2")), y: Number(line.getAttribute("y2")) },
        tip: { x: p.left + p.width / 14, y: p.top + p.height / 18 },
      };
    }, MIRA.session);
  await expect
    .poll(async () => {
      const e = await ends();
      return e.visible && near(e.end, e.tip);
    })
    .toBe(true);
  await page.screenshot({ path: info.outputPath("docked-chat.png") });
});

test("the docked chat drags by its header and minimises to a strip, its tether still on the tip @p1", async ({
  page,
}, info) => {
  const { frameA } = await openTiles(page);
  const ship = await refOf(page, frameA, "checkbox", "Ship it");
  expect(
    await drive(page, frameA, MIRA, { kind: "act", action: "hover", ref: ship }),
  ).toMatchObject({
    status: "ok",
  });
  await page.evaluate(
    async ([path, session]) => {
      const pointer = document
        .querySelector(`[data-agent-cursor="${session}"] .cs-agent-pointer`)!
        .getBoundingClientRect();
      (await import(/* @vite-ignore */ path)).openCursorChat(
        session,
        { x: pointer.left + 1, y: pointer.top + 1 },
        "cursor",
      );
    },
    ["/src/features/presence/lib/cursor-chat-open.ts", MIRA.session] as const,
  );
  const chat = page.locator(`[data-cursor-chat="${MIRA.session}"][data-open]`);
  await expect(chat).toBeVisible();
  const tetherOnTip = async () =>
    page.evaluate((session) => {
      const line = document.querySelector(`[data-chat-tether="${session}"] line`)!;
      const p = document
        .querySelector(`[data-agent-cursor="${session}"] .cs-agent-pointer`)!
        .getBoundingClientRect();
      const end = { x: Number(line.getAttribute("x2")), y: Number(line.getAttribute("y2")) };
      const tip = { x: p.left + p.width / 14, y: p.top + p.height / 18 };
      return (
        getComputedStyle(line).visibility === "visible" &&
        Math.abs(end.x - tip.x) <= 1 &&
        Math.abs(end.y - tip.y) <= 1
      );
    }, MIRA.session);
  await expect.poll(tetherOnTip).toBe(true);
  await page.screenshot({ path: info.outputPath("chat-open.png") });
  // Dragged by its header to the left: it stays there, and the tether follows.
  const head = chat.locator("[data-drag-handle]");
  const box = (await head.boundingBox())!;
  const before = (await chat.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 40 - 200, box.y + box.height / 2 - 140, { steps: 8 });
  await page.mouse.up();
  const dragged = (await chat.boundingBox())!;
  expect(Math.abs(dragged.x - (before.x - 200))).toBeLessThanOrEqual(1);
  expect(Math.abs(dragged.y - (before.y - 140))).toBeLessThanOrEqual(1);
  await expect.poll(tetherOnTip).toBe(true);
  await page.screenshot({ path: info.outputPath("chat-dragged.png") });
  // Minimised: the strip stays where it was, tethered.
  await chat.getByRole("button", { name: "Minimise" }).click();
  await expect(chat).toHaveAttribute("data-minimized", "");
  expect(Math.round((await chat.boundingBox())!.x)).toBe(Math.round(dragged.x));
  await expect.poll(tetherOnTip).toBe(true);
  await page.screenshot({ path: info.outputPath("chat-minimised.png") });
  // A press restores it.
  await chat.locator("[data-drag-handle]").click();
  await expect(chat).not.toHaveAttribute("data-minimized", "");
});
