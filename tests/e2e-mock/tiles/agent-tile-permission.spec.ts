// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An agent in a tile asks for permission: its chat shows a card with the runtime's own choices,
 * the peek of what it wants to run before Allow, in place of the "Input needed" line. Answered
 * from the card, exactly the chosen keystroke goes to its PTY and the card reads "Answered here";
 * answered in its CLI, the card resolves in place with what the clearing hook says and keeps no
 * button.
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
const ask = (command: string, atMs: number) => ({
  runtime: "claude",
  tool: "Bash",
  preview: { kind: "command", text: command, cut: false, lines: 1 },
  choices: CHOICES,
  at_ms: atMs,
});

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

/** What the app wrote to the worker's PTY since `from`. */
const writesSince = (page: Page, from: number) =>
  page.evaluate(
    ([session, from]) =>
      (window as unknown as { __mockPtyWrites: [string, string][] }).__mockPtyWrites
        .slice(from)
        .filter(([s]) => s === session)
        .map(([, data]) => data),
    [SESSION, from] as const,
  );
const writeCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mockPtyWrites: unknown[] }).__mockPtyWrites.length);

test("a permission ask is answered from the agent tile's chat card and from its CLI @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  expect((await openAgent(page)).status).toBe("opened");
  const tile = page.locator(`[data-tile-body="${KEY}"]`);
  await expect(tile.getByPlaceholder("Message Scout")).toBeVisible();
  const card = tile.getByTestId("permission-card");
  const resolved = tile.getByTestId("permission-resolved");

  // Answered from the card: the peek comes first, then the runtime's choices; Allow once writes
  // exactly "1" and nothing else, and the card reads "Answered here".
  await hookFrom(page, "UserPromptSubmit");
  await hookFrom(page, "PermissionRequest", { ask: ask("pnpm test --filter tiling", 1) });
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("region", { name: "What Scout wants to run" })).toHaveText(
    "pnpm test --filter tiling",
  );
  await expect(card.getByRole("button")).toHaveText([
    "Allow once",
    "Always allow Bash(pnpm test:*) in this project",
    "No, tell it what to do",
    "Open its CLI",
  ]);
  await expect(tile.getByTestId("chat-overlay-needs")).toHaveCount(0);
  const before = await writeCount(page);
  await card.getByRole("button", { name: "Allow once" }).click();
  await expect(resolved).toContainText(
    "Scout asked to run pnpm test --filter tiling. Answered here",
  );
  await expect(card).toHaveCount(0);
  expect(await writesSince(page, before)).toEqual(["1"]);
  await hookFrom(page, "PostToolUse");
  await expect(resolved).toContainText("Answered here");
  await expect(resolved.getByRole("button")).toHaveCount(0);

  // Answered in its CLI: the clearing hook resolves the card in place and its buttons go.
  await hookFrom(page, "PermissionRequest", { ask: ask("rm -rf build", 2) });
  await expect(card).toHaveCount(1);
  await hookFrom(page, "PostToolUse");
  await expect(card).toHaveCount(0);
  await expect(resolved).toContainText("Scout asked to run rm -rf build. Allowed in its CLI");

  // A clearing hook that says nothing of the answer claims only that the CLI answered.
  await hookFrom(page, "PermissionRequest", { ask: ask("git push", 3) });
  await expect(card).toHaveCount(1);
  const quiet = await writeCount(page);
  await hookFrom(page, "UserPromptSubmit");
  await expect(card).toHaveCount(0);
  await expect(resolved).toContainText("Scout asked to run git push. Answered in its CLI");
  await expect(tile.getByRole("button", { name: "Allow once" })).toHaveCount(0);
  expect(await writesSince(page, quiet)).toEqual([]);
});
