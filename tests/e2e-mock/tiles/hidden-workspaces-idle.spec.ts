// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { activeTeamKey, holdLayout, writeLayout } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

/**
 * Many workspaces open, with tiles on (`?tiles=on`): only the ones on screen do live work. A
 * workspace kept but hidden (out of the tree) keeps its state and its terminal's session, but
 * draws nothing and runs nothing: no renders in its body, and no backend call about it. Shown
 * again, its terminal shows every byte its shell wrote while it was hidden.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
// The content workspace's shell.
const SHELL = "demo-shell";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;
const MANAGER = "/src/shared/terminal/terminal-manager.ts";
const SHOWN: SavedNode = split("row", [leaf(CONTENT_WS), leaf(NOTES)]);
const HIDDEN: SavedNode = split("row", [leaf(NOTES), leaf(INBOX)]);
/** The one call about a hidden workspace's shell that keeps running: the app's agent liveness
 *  floor, batched over every terminal (`use-agent-liveness-monitor.ts`). */
const APP_WIDE = "sessions_have_live_agent";
/** How long the hidden workspace is watched for work. */
const WINDOW_MS = 10_000;

const body = (page: Page) => page.locator(`[data-tile-body="${CONTENT_WS}"]`);

/** Opens more workspaces, so the hidden one is one of many. */
const openScratches = (page: Page, count: number) =>
  page.evaluate(
    ([teamKey, count]) => {
      window.__stores!.useViewerStore.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            ...Array.from({ length: count }, (_, i) => ({
              id: `generic:/mock/scratch/idle${i + 1}`,
              kind: "generic",
              name: `idle-${i + 1}`,
              cwd: `/mock/scratch/idle${i + 1}`,
              status: "ready",
            })),
          ] as never,
        },
      }));
    },
    [TEAM_KEY, count] as const,
  );

/** From now on, counts the backend calls that name the workspace or its shell, by command, and
 *  the DOM changes in its body (what its renders commit). */
const watchWork = (page: Page) =>
  page.evaluate(
    ([ws, shell]) => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args?: unknown, ...rest: unknown[]) => unknown;
        };
        __idleWork: { calls: Record<string, number>; mutations: number; stop: () => void };
      };
      const calls: Record<string, number> = {};
      const invoke = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = function (cmd, args, ...rest) {
        let named = false;
        try {
          const text = JSON.stringify(args ?? null);
          named = text.includes(ws) || text.includes(`"${shell}"`);
        } catch {
          // An argument that doesn't serialize names nothing here.
        }
        if (named) calls[cmd] = (calls[cmd] ?? 0) + 1;
        return invoke.call(this, cmd, args, ...rest);
      };
      const target = document.querySelector(`[data-tile-body="${ws}"]`)!;
      const work = { calls, mutations: 0, stop: () => {} };
      const observer = new MutationObserver((records) => (work.mutations += records.length));
      observer.observe(target, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      work.stop = () => {
        observer.disconnect();
        w.__TAURI_INTERNALS__.invoke = invoke;
      };
      w.__idleWork = work;
    },
    [CONTENT_WS, SHELL] as const,
  );

const takeWork = (page: Page) =>
  page.evaluate(() => {
    const { calls, mutations, stop } = (
      window as unknown as {
        __idleWork: { calls: Record<string, number>; mutations: number; stop: () => void };
      }
    ).__idleWork;
    stop();
    return { calls, mutations };
  });

const write = (page: Page, text: string) =>
  page.evaluate(
    ([session, text]) =>
      (
        window as unknown as { __mockTerminalWrite(session: string, text: string): void }
      ).__mockTerminalWrite(session, text),
    [SHELL, text] as const,
  );

/** The shell display's buffer as text. */
const textOf = (page: Page) =>
  page.evaluate(
    async ([module, session]) => {
      const { terminalManager } = await import(/* @vite-ignore */ module);
      const buffer = terminalManager.terminal(session)?.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < (buffer?.length ?? 0); i++)
        lines.push(buffer!.getLine(i)?.translateToString(true) ?? "");
      return lines.join("\n");
    },
    [MANAGER, SHELL] as const,
  );

/** Whether anything in the body draws: its content's children laid out. */
const bodyDraws = (page: Page) =>
  body(page).evaluate((el) =>
    [...el.querySelectorAll("[data-tile-content] > *")].some(
      (child) => (child as HTMLElement).getClientRects().length > 0,
    ),
  );

test("a hidden workspace idles, keeps its state, and shows what its shell wrote meanwhile @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect
    .poll(
      () =>
        page.evaluate((teamKey) => {
          const s = window.__stores?.useViewerStore.getState();
          if (!s?.stateLoaded || !s.terminalLayout.hydrated) return null;
          return s.activeWorkspace[teamKey] ?? null;
        }, TEAM_KEY),
      { timeout: 60_000 },
    )
    .toBe(FOREMAN);
  await openScratches(page, 6);
  await holdLayout(page, TEAM_KEY);

  // Shown: the workspace and its shell draw.
  await writeLayout(page, TEAM_KEY, SHOWN);
  await expect(body(page)).toHaveAttribute("data-tile-shown", "true");
  await expect(page.locator(`[data-focus-pane="${SHELL}"] .xterm`)).toHaveCount(1);
  await write(page, "before-hide\r\n");
  await expect.poll(() => textOf(page)).toContain("before-hide");
  expect(await bodyDraws(page)).toBe(true);

  // Hidden: kept, but nothing in it draws, and its display is parked.
  await writeLayout(page, TEAM_KEY, HIDDEN);
  await expect(body(page)).toHaveAttribute("data-tile-shown", "false");
  await expect.poll(() => bodyDraws(page)).toBe(false);
  await expect(page.locator(`[data-focus-pane="${SHELL}"] .xterm`)).toHaveCount(0);

  // Over a window, with its shell writing, the hidden workspace commits nothing and calls nothing.
  await watchWork(page);
  for (let i = 1; i <= 5; i++) {
    await write(page, `while-hidden-${i}\r\n`);
    await page.waitForTimeout(WINDOW_MS / 5);
  }
  const work = await takeWork(page);
  console.log(`hidden workspace, ${WINDOW_MS / 1000} s: ${JSON.stringify(work)}`);
  // The app-wide agent liveness floor probes every terminal's agent for the needs-you dots the
  // nav shows for every workspace, hidden or not: that is not the hidden workspace's own work.
  const { [APP_WIDE]: _appWide, ...own } = work.calls;
  expect({ calls: own, mutations: work.mutations }).toEqual({ calls: {}, mutations: 0 });

  // Shown again: it draws at once, with every line its shell wrote while hidden.
  await writeLayout(page, TEAM_KEY, SHOWN);
  await expect(body(page)).toHaveAttribute("data-tile-shown", "true");
  await expect.poll(() => bodyDraws(page)).toBe(true);
  await expect(page.locator(`[data-focus-pane="${SHELL}"] .xterm`)).toHaveCount(1);
  await expect
    .poll(() => textOf(page))
    .toMatch(/before-hide[\s\S]*while-hidden-1[\s\S]*while-hidden-5/);
});
