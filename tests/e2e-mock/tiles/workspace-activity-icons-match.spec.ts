// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "@playwright/test";

import { mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * One agent session reads the same in the Agents list and the Workspaces list: the Running row of
 * a saved agent's session and that session's row under its workspace draw the same activity icon
 * (state, glyph and accessible name) when it needs you, when it works and when it is idle; and a
 * collapsed workspace's row shows the most urgent of its agents' states.
 *
 * The team world (`?agents=team`) runs two saved-agent sessions in the BUG-151 workspace: Triage
 * (`BUG-151#triage`) and Reviewer (`BUG-142#crosscheck`). Each state is set on the session as the
 * host's `sessions` projection carries it: the roster `state` the Agents list's Running rows read,
 * the `effectiveStatus` the Workspaces list reads, and `agent`, the saved agent the session runs.
 * A question also puts the session in the host's needs-you set.
 */

const ORG = "acme/widgets";
const TEAM = "default";
const WORKSPACE = "BUG-151";
const TRIAGE = {
  agent: "acme/backend/triage",
  handle: "BUG-151#triage",
  session: "sess-notify-lead",
};
const REVIEWER = {
  agent: "acme/backend/reviewer",
  handle: "BUG-142#crosscheck",
  session: "sess-login-crosscheck",
};
/** The workspace's third agent, which waits on an approval in the world as it boots. */
const SPEC_WRITER = { session: "sess-notify-spec", needsYou: "agent:sess-notify-spec:permission" };

type Session = typeof TRIAGE;
type Activity = { state: string | null; label: string | null; icon: string | null };

type MockWindow = Window & {
  __mockAgents: { setSession(sessionId: string, patch: Record<string, unknown>): void };
  __mockNeedsYou: { put(row: Record<string, unknown>): void; remove(id: string): void };
};

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

/** The session's row as the host projects it in each state. */
const ROWS = {
  needs: { state: "needs-you", effectiveStatus: "awaiting-answer" },
  running: { state: "running", effectiveStatus: "running" },
  idle: { state: "idle", effectiveStatus: "idle" },
} as const;

async function setState(page: Page, s: Session, state: keyof typeof ROWS) {
  await page.evaluate(
    ([s, row, org, team, workItem]) => {
      const w = window as unknown as MockWindow;
      w.__mockAgents.setSession(s.session, { ...row, agent: s.agent });
      const id = `agent:${s.session}:question`;
      if (row.state === "needs-you")
        w.__mockNeedsYou.put({ id, kind: "question", session: s.session, org, team, workItem });
      else w.__mockNeedsYou.remove(id);
    },
    [s, ROWS[state], ORG, TEAM, WORKSPACE] as const,
  );
}

async function openBoth(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?scenario=onboarded&agents=team&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 90_000 }).toBe(true);
  // The Agents tab, where a saved agent's Running rows show.
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId("identity-menu-agents")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId("identity-menu-agents").click();
  await expect(page.getByTestId("agents-tab")).toBeVisible();
  // The left nav's Workspaces list.
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

/** Shows the saved agent's Running view in the Agents tab, as the sidebar's list does. */
async function showRunning(page: Page, agentKey: string) {
  await page.evaluate(async (agentKey) => {
    const { useAgentsStore } = await import(
      /* @vite-ignore */ "/src/features/agents/stores/agents-store.ts"
    );
    const { showAgent } = await import(
      /* @vite-ignore */ "/src/features/agents/components/agents-tab-nav.ts"
    );
    for (let i = 0; i < 100; i++) {
      if (useAgentsStore.getState().rows?.some((r: { key: string }) => r.key === agentKey)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    showAgent(agentKey);
  }, agentKey);
  await page.getByRole("tab", { name: /^Running/ }).click();
  await expect(page.getByTestId("agent-running-view")).toBeVisible();
}

const activityOf = (icon: Locator): Promise<Activity> =>
  icon.evaluate((el) => ({
    state: el.getAttribute("data-state"),
    label: el.getAttribute("aria-label"),
    icon: el.getAttribute("data-icon"),
  }));

/** The session's icon on its Running row in the Agents tab. */
async function runningIcon(page: Page, s: Session) {
  await showRunning(page, s.agent);
  return page.locator(
    `[data-testid="agent-instance"][data-handle="${s.handle}"] [data-activity-icon]`,
  );
}

const EXPECTED: Record<keyof typeof ROWS, Activity> = {
  needs: { state: "needs", label: "Needs you", icon: "question" },
  running: { state: "running", label: "Working", icon: "thinking" },
  idle: { state: "idle", label: "Ready", icon: "ready" },
};

test("a session's icon in the Workspaces list matches its Running row in the Agents list, and the workspace shows the most urgent @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const list = await openBoth(page);
  const row = list.locator(`[data-workspace-row='${WORKSPACE}']`);
  const rowIcon = row.locator("[data-activity-icon]");
  const agentIcon = (s: Session) =>
    list.locator(`button[data-agent-row='${s.handle}'] [data-activity-icon]`);
  const expanded = async (open: boolean) => {
    const toggle = row.getByRole("button", {
      name: open ? /^Show .*'s tiles$/ : /^Hide .*'s tiles$/,
    });
    if (await toggle.count()) await toggle.click();
  };

  // Quiet the spec writer's approval, so the workspace's own state comes from the two agents.
  await page.evaluate(
    ([session, id]) => {
      const w = window as unknown as MockWindow;
      w.__mockAgents.setSession(session, { effectiveStatus: "running" });
      w.__mockNeedsYou.remove(id);
    },
    [SPEC_WRITER.session, SPEC_WRITER.needsYou] as const,
  );
  await setState(page, TRIAGE, "running");
  await setState(page, REVIEWER, "running");

  // Both working: the collapsed workspace row says working.
  await expanded(false);
  await expect(rowIcon).toHaveAttribute("data-state", "running");

  // Triage needs you, Reviewer works, then Reviewer goes idle: each step, each session's two
  // icons agree, and the workspace row says needs you.
  const steps: [keyof typeof ROWS, keyof typeof ROWS][] = [
    ["needs", "running"],
    ["needs", "idle"],
  ];
  for (const [triage, reviewer] of steps) {
    await setState(page, TRIAGE, triage);
    await setState(page, REVIEWER, reviewer);

    await expanded(false);
    await expect(rowIcon).toHaveAttribute("data-state", "needs");
    expect(await activityOf(rowIcon)).toEqual(EXPECTED.needs);

    await expanded(true);
    for (const [s, state] of [
      [TRIAGE, triage],
      [REVIEWER, reviewer],
    ] as const) {
      const nested = agentIcon(s);
      await expect(nested).toHaveAttribute("data-state", EXPECTED[state].state!);
      const running = await runningIcon(page, s);
      await expect(running).toHaveAttribute("data-state", EXPECTED[state].state!);
      expect(await activityOf(nested), `${s.handle} ${state}`).toEqual(EXPECTED[state]);
      expect(await activityOf(running), `${s.handle} ${state}`).toEqual(EXPECTED[state]);
    }
  }
});
