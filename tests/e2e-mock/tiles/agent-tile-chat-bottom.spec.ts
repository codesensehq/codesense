// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await seedLongChat(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

/**
 * An agent's chat in a tile of main keeps its composer, and the hint line under it, at the foot of
 * the tile body: through a window resize and while the activity row above the composer changes,
 * and after Jump to latest scrolls its conversation back down, in main and in the bottom slot.
 */

type Internals = {
  invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown>;
  runCallback: (id: number, p: unknown) => void;
};
declare global {
  interface Window {
    __chatLast: number;
    __emitInbox: (messageIds: number[]) => void;
  }
}

/** Every thread read answers with a long log (enough rows to overflow a tile), and
 *  `window.__chatLast` / `__emitInbox` land newer mail. */
const seedLongChat = (page: Page) =>
  page.addInitScript(() => {
    window.__chatLast = 60;
    const now = Date.now();
    const make = (handle: string) => ({
      handle,
      roles: [],
      messages: Array.from({ length: window.__chatLast }, (_, i) => {
        const mine = (i + 1) % 3 === 0;
        return {
          id: i + 1,
          team: { org: "acme", team: "widgets" },
          from: mine ? "human" : handle,
          fromName: mine ? "You" : "Scout",
          to: mine ? handle : "human",
          toName: mine ? "Scout" : "You",
          toRole: null,
          text: `line ${i + 1}: ${"lorem ipsum dolor sit amet ".repeat(((i + 1) % 4) * 3 + 1)}`,
          contentType: "markdown",
          createdAtMs: now - (100 - i) * 60_000,
          inReplyTo: null,
          via: null,
          replyTo: null,
          summary: null,
          unread: false,
          delivery: null,
        };
      }),
    });
    let inner: Internals | undefined;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => inner,
      set: (v: Internals) => {
        const orig = v.invoke.bind(v);
        const handlers: number[] = [];
        window.__emitInbox = (messageIds) =>
          handlers.forEach((h) =>
            v.runCallback(h, {
              event: "agent-inbox-changed",
              id: 1,
              payload: { changes: [{ team: { org: "acme", team: "widgets" }, messageIds }] },
            }),
          );
        v.invoke = (cmd, args) => {
          if (cmd === "plugin:event|listen" && args?.event === "agent-inbox-changed")
            handlers.push(Number(args.handler));
          if (cmd === "list_role_chat") return Promise.resolve(undefined);
          return cmd === "list_session_inbox" || cmd === "list_thread_inbox"
            ? Promise.resolve(make(String(args?.handle ?? args?.session ?? "x")))
            : orig(cmd, args);
        };
        inner = v;
      },
    });
  });

/** Scrolls the chat up, lands newer mail, clicks Jump to latest from the composer, then reveals a
 *  terminal taller than the tile under the chat: the chat is back at its end. */
async function jumpToLatest(page: Page) {
  const msgs = tile(page).getByTestId("ibx-msgs");
  await expect(msgs).toBeVisible();
  await expect
    .poll(() => msgs.evaluate((el) => el.scrollHeight > el.clientHeight + 200))
    .toBe(true);
  // The reader's scroll up has to hold: a layout settling as the chat loads can put it back.
  await expect
    .poll(async () => {
      await msgs.evaluate((el) => (el.scrollTop = 0));
      return msgs.evaluate((el) => el.scrollTop);
    })
    .toBe(0);
  await page.waitForTimeout(300);
  await expect.poll(() => msgs.evaluate((el) => el.scrollTop)).toBe(0);
  await page.evaluate(() => {
    const ids = [window.__chatLast + 1, window.__chatLast + 2];
    window.__chatLast += 2;
    window.__emitInbox(ids);
  });
  const jump = tile(page).getByRole("button", { name: /Jump to latest/ });
  await expect(jump).toBeVisible();
  // A person clicks it from the composer, with focus there.
  await tile(page).getByPlaceholder("Message Scout").focus();
  await jump.click();
  await expect(jump).toBeHidden();
  // Then something under the chat reveals a part of a terminal taller than its tile: the chat
  // must not be carried up with it (the same probe as the resize test's).
  await tile(page).evaluate((body) => {
    const probe = document.createElement("div");
    probe.style.cssText = "height:900px;width:10px";
    body.querySelector(".ibx-split-term")!.appendChild(probe);
    probe.scrollIntoView({ block: "end" });
  });
  await expect
    .poll(() => msgs.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThanOrEqual(1);
}

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SESSION = "sess-team-scout";
const KEY = `agent:${ORG}:default/scout`;
const WORLD = "/?agents=team&tiles=on&worker=1";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";
// The composer's own bottom padding (9 px) is the whole gap when the chat sits at the foot.
const SLACK = 12;

const tile = (page: Page) => page.locator(`[data-tile-body="${KEY}"]`);

/** Px between the tile body's bottom edge and the composer's hint line's. */
const gapBelowHint = (page: Page) =>
  tile(page).evaluate((body) => {
    const hint = body.querySelector(".ibx-comp-keys");
    if (!hint) return Number.NaN;
    return body.getBoundingClientRect().bottom - hint.getBoundingClientRect().bottom;
  });

/** Opens the worker's agent in a tile beside main's content, as a Move to ▸ or a drop does. */
const openScout = (page: Page) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, org, beside]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name: "scout" };
      const rows = useInboxSessionsStore.getState().sessions;
      openTerminalInTile(teamKey, ref, { beside, axis: "row", side: "after" }, rows);
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, CONTENT_WS] as const,
  );

const expectAtFoot = async (page: Page) => {
  await expect(tile(page).getByPlaceholder("Message Scout")).toBeVisible();
  await expect.poll(() => gapBelowHint(page)).toBeGreaterThanOrEqual(0);
  await expect.poll(() => gapBelowHint(page)).toBeLessThanOrEqual(SLACK);
};

/** A permission ask on the worker in the host's needs-you set, or none: the activity row changes. */
const setNeeds = (page: Page, on: boolean) =>
  page.evaluate(
    ([session, org, on]) => {
      const set = (
        window as unknown as {
          __mockNeedsYou: { put(row: unknown): void; remove(id: string): void };
        }
      ).__mockNeedsYou;
      const id = `agent:${session}:permission`;
      if (on) set.put({ id, kind: "permission", session, org, team: "default", workItem: null });
      else set.remove(id);
    },
    [SESSION, ORG, on] as const,
  );

test("a main tile's chat keeps its composer at the tile's foot through resizes and activity changes @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 1300 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  await openScout(page);
  await expectAtFoot(page);

  for (const size of [
    { width: 1300, height: 1250 },
    { width: 1600, height: 1500 },
    { width: 1200, height: 1350 },
  ]) {
    await page.setViewportSize(size);
    await expectAtFoot(page);
  }

  await setNeeds(page, true);
  await expect(tile(page).getByTestId("agent-activity-row")).toHaveAttribute(
    "data-state",
    "input-needed",
  );
  await expectAtFoot(page);
  await setNeeds(page, false);
  await expect(tile(page).getByTestId("agent-activity-row")).toHaveAttribute(
    "data-state",
    "working",
  );
  await expectAtFoot(page);
  await page.setViewportSize({ width: 1500, height: 1260 });
  await expectAtFoot(page);
  // A terminal taller than its tile (a refit still on its way after a resize) is under the chat:
  // revealing a part of it must not scroll the chat out of place.
  await tile(page).evaluate((body) => {
    const probe = document.createElement("div");
    probe.style.cssText = "height:900px;width:10px";
    body.querySelector(".ibx-split-term")!.appendChild(probe);
    probe.scrollIntoView({ block: "end" });
  });
  await expectAtFoot(page);
});

test("Jump to latest in a main tile's chat leaves the composer at the tile's foot @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 1300 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  await openScout(page);
  await expectAtFoot(page);
  await jumpToLatest(page);
  await expectAtFoot(page);
});

test("Jump to latest in a bottom-slot tile's chat leaves the composer at the tile's foot @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  // Main off, so the tiles draw in the bottom slot.
  await page.addInitScript(() => localStorage.removeItem("mock.tilesMainWorkspace"));
  await page.setViewportSize({ width: 1600, height: 1300 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  expect(await mainSlotOn(page)).toBe(false);
  await holdLayout(page, TEAM_KEY);
  await page.evaluate(() => window.__stores!.useViewerStore.getState().setTerminalSplitRatio(0.1));
  await openScout(page);
  await expect(tile(page)).toHaveCount(1);
  await expectAtFoot(page);
  await jumpToLatest(page);
  await expectAtFoot(page);
});
