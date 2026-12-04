// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A permission ask in a small agent tile is one line: a 300×220 tile shows a long-path ask one
 * line high with its file name whole. Narrowed, the agent's name ellipsizes first, then Review
 * becomes its icon, then the line wraps to two, and the file name is never cut. Review opens the
 * full card in place, with the thread's nodes kept, and Esc from the card closes it again.
 */

// The agents world's team, with `?worker=1`'s team worker, named in a tile by its agent key.
const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SESSION = "sess-team-scout";
const KEY = `agent:${ORG}:default/scout`;
const WORLD = "/?agents=team&tiles=on&worker=1";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";

const CHOICES = [
  { id: "allow-once", label: "Allow once", keys: "1" },
  { id: "allow-suggested", label: "Always allow Bash(pnpm test:*) in this project", keys: "2" },
  { id: "deny", label: "No, tell it what to do", keys: "\u001b" },
];

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

const openAgent = (page: Page) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, org, beside]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name: "scout" };
      const rows = useInboxSessionsStore.getState().sessions;
      return openTerminalInTile(teamKey, ref, { beside, axis: "row", side: "after" }, rows) as {
        status: string;
      };
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, CONTENT_WS] as const,
  );

/** A Claude Code hook from the worker, as the hook route emits it. */
const hookFrom = (page: Page, event: string, extra: Record<string, unknown> = {}) =>
  page.evaluate(
    ([session, payload]) =>
      (
        window as unknown as {
          __mockTerminalHook(session: string, payload: Record<string, unknown>): void;
        }
      ).__mockTerminalHook(session, payload),
    [
      SESSION,
      {
        status: event === "PermissionRequest" ? "needs-permission" : "running",
        hook_event: event,
        ...extra,
      },
    ] as const,
  );

const PATH =
  "/repo/src/features/viewer/components/very/deep/folders/permission-one-line-card.layout.tsx";
const editAsk = {
  runtime: "claude",
  tool: "Edit",
  preview: { kind: "diff", text: "-a\n+b", cut: false, path: PATH, lines: 2 },
  choices: CHOICES,
  at_ms: 1,
};

/** Sizes the agent tile to `width` × `height` by sizing the window around it. */
async function sizeTile(page: Page, width: number, height: number) {
  const tile = page.locator(`[data-tile-body="${KEY}"]`);
  for (let i = 0; i < 3; i++) {
    const box = (await tile.boundingBox())!;
    const view = page.viewportSize()!;
    if (Math.round(box.width) === width && Math.round(box.height) === height) return;
    await page.setViewportSize({
      width: Math.round(view.width + width - box.width),
      height: Math.round(view.height + height - box.height),
    });
    // Either side may be the one off: wait for the tile to change size at all.
    await expect
      .poll(async () => {
        const now = (await tile.boundingBox())!;
        return Math.abs(now.width - box.width) + Math.abs(now.height - box.height);
      })
      .toBeGreaterThan(0.5);
  }
}

test("a small agent tile shows an ask on one line that never cuts its file name @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page), { timeout: 30_000 }).toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  expect((await openAgent(page)).status).toBe("opened");
  const tile = page.locator(`[data-tile-body="${KEY}"]`);
  await expect(tile.getByPlaceholder("Message Scout")).toBeVisible();
  await sizeTile(page, 300, 220);

  await hookFrom(page, "UserPromptSubmit");
  await hookFrom(page, "PermissionRequest", { ask: editAsk });
  const line = tile.getByTestId("permission-line");
  await expect(line).toHaveAccessibleName(`Scout asks to edit ${PATH}`);
  await expect(tile.getByTestId("permission-card")).toHaveCount(0);
  const file = line.locator(".ibx-ask-line-file");
  await expect(file).toHaveText("permission-one-line-card.layout.tsx");
  await expect(file).toHaveAttribute("title", PATH);
  const review = line.getByRole("button", { name: "Review" });

  // Narrowed step by step: the name ellipsizes, then Review becomes its icon, then the line
  // wraps; never back, and the file name whole at every step. The name is cut only between its
  // whole width and its few-pixel floor, a band some fonts make under 10 px, so the steps are 4.
  const seen: string[] = [];
  await sizeTile(page, 490, 220);
  for (let shrunk = 4; shrunk <= 240; shrunk += 4) {
    const view = page.viewportSize()!;
    await page.setViewportSize({ width: view.width - 4, height: view.height });
    await page.waitForTimeout(50);
    const state = await line.evaluate((el) => {
      const who = el.querySelector(".ibx-ask-line-who")!;
      const file = el.querySelector(".ibx-ask-line-file")!;
      const fit = el.getAttribute("data-fit");
      const cut = who.scrollWidth > who.clientWidth;
      return {
        step: fit === "label" ? (cut ? "name cut" : "whole") : fit!,
        fileWhole: file.scrollWidth <= file.clientWidth,
        fileInside: file.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5,
        lineHigh: el.getBoundingClientRect().height,
        buttonHigh: el.querySelector("button")!.getBoundingClientRect().height,
      };
    });
    expect(state.fileWhole).toBe(true);
    expect(state.fileInside).toBe(true);
    if (state.step !== "wrap") expect(state.lineHigh).toBeLessThanOrEqual(state.buttonHigh + 1);
    if (seen.at(-1) !== state.step) seen.push(state.step);
  }
  expect(seen).toEqual(["whole", "name cut", "icon", "wrap"]);
  await expect(review).toHaveAccessibleName("Review");

  // Review opens the full card in place: the thread's nodes stay, focus is on the peek.
  await sizeTile(page, 300, 220);
  const thread = await tile.locator(".ibx-ov-chat").elementHandle();
  await review.focus();
  await page.keyboard.press("Enter");
  const card = tile.getByTestId("permission-card");
  await expect(card).toBeVisible();
  const peek = card.getByRole("region", { name: "What Scout wants to change" });
  await expect(peek).toBeFocused();
  expect(await thread!.evaluate((el) => el.isConnected)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(review).toBeFocused();
  expect(await thread!.evaluate((el) => el.isConnected)).toBe(true);
  // The chat stays on Chat: Esc in the card never flipped it to the CLI.
  await expect(tile.getByPlaceholder("Message Scout")).toBeVisible();

  // Answered in its CLI, the line goes.
  await hookFrom(page, "PostToolUse");
  await expect(line).toHaveCount(0);
});
