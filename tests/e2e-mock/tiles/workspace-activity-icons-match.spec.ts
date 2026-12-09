// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { installAgentListPane, routeAgentListKit } from "../agent-list-support";
import { mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * One agent session reads the same in the Live agents list and the Workspaces list: the session's
 * row under its workspace draws the mark the Live agents row draws, and the workspace's own row
 * shows the most urgent of its agents' marks, with the mark's words as its name. One vocabulary
 * (`shared/lib/status-mark.ts`): the Live agents pane draws the same marks through the kit.
 *
 * The team world (`?agents=team`) runs two saved-agent sessions in the BUG-151 workspace: Triage
 * (`BUG-151#triage`) and Reviewer (`BUG-142#crosscheck`). Each state is set on the session's
 * `effectiveStatus`, which both lists read from the host's `sessions` projection.
 */

const PANE_SOURCE = "src/features/shell/slots/__fixtures__/agent-list-pane.html";
const WORKSPACE = "BUG-151";
const TRIAGE = { handle: "BUG-151#triage", session: "sess-notify-lead" };
const REVIEWER = { handle: "BUG-142#crosscheck", session: "sess-login-crosscheck" };
/** The workspace's third agent, which waits on an approval in the world as it boots. */
const SPEC_WRITER = { session: "sess-notify-spec", needsYou: "agent:sess-notify-spec:permission" };

type Session = typeof TRIAGE;

type MockWindow = Window & {
  __mockAgents: { setSession(sessionId: string, patch: Record<string, unknown>): void };
  __mockNeedsYou: { put(row: Record<string, unknown>): void; remove(id: string): void };
};

/** Each state as the host projects it, and the mark and words both lists draw for it. */
const STATES = {
  thinking: { effectiveStatus: "thinking", mark: "thinking", words: "Thinking" },
  permission: { effectiveStatus: "paused", mark: "permission", words: "Needs approval" },
  idle: { effectiveStatus: "idle", mark: "ready", words: "Ready" },
} as const;
type State = keyof typeof STATES;

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
  await routeAgentListKit(page);
  await installAgentListPane(page, PANE_SOURCE, "agent-list");
});

async function setState(page: Page, s: Session, state: State) {
  await page.evaluate(
    ([session, effectiveStatus]) => {
      const w = window as unknown as MockWindow;
      w.__mockAgents.setSession(session, {
        state: effectiveStatus === "paused" ? "needs-you" : "running",
        effectiveStatus,
      });
    },
    [s.session, STATES[state].effectiveStatus] as const,
  );
}

/** Shows the left nav's Live agents list (the built-in pane). A hidden pane holds its updates
 *  until it is shown again, so each read switches the nav to it first. */
async function showLive(page: Page) {
  await page.evaluate(async () => {
    const { openLiveAgents } = await import("/src/features/workspaces-nav/lib/agents-nav-tab.ts");
    openLiveAgents();
  });
  const pane = page.getByTestId("live-agents").frameLocator("iframe");
  await expect(pane.locator(`.al-row[data-handle="${TRIAGE.handle}"]`)).toBeVisible({
    timeout: 20_000,
  });
  return pane;
}

/** Shows the left nav's Workspaces list. */
async function showWorkspaces(page: Page) {
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

async function openWorld(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?scenario=onboarded&agents=team&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 90_000 }).toBe(true);
  // Quiet the spec writer's approval, so the workspace's own mark comes from the two agents.
  await page.evaluate(
    ([session, id]) => {
      const w = window as unknown as MockWindow;
      w.__mockAgents.setSession(session, { state: "running", effectiveStatus: "thinking" });
      w.__mockNeedsYou.remove(id);
    },
    [SPEC_WRITER.session, SPEC_WRITER.needsYou] as const,
  );
}

test("a session's mark in the Workspaces list matches its Live agents row, and the workspace shows the most urgent @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openWorld(page);
  await setState(page, TRIAGE, "thinking");
  await setState(page, REVIEWER, "thinking");

  const list = await showWorkspaces(page);
  const row = list.locator(`[data-workspace-row='${WORKSPACE}']`);
  const rowMark = row.locator("[data-mark]").first();
  const nestedMark = (s: Session) =>
    list.locator(`button[data-agent-row='${s.handle}'] [data-mark]`);
  const expanded = async (open: boolean) => {
    const toggle = row.getByRole("button", {
      name: open ? /^Show .*'s tiles$/ : /^Hide .*'s tiles$/,
    });
    if (await toggle.count()) await toggle.click();
  };

  // Both thinking: the collapsed workspace row thinks, in the mark's own words.
  await expanded(false);
  await expect(rowMark).toHaveAttribute("data-mark", STATES.thinking.mark);
  await expect(rowMark).toHaveAttribute("aria-label", STATES.thinking.words);

  // Triage needs approval while Reviewer thinks, then Reviewer goes idle: each step, the Live
  // agents row and the session's row under its workspace draw the same mark, and the workspace
  // row shows the approval.
  const steps: [State, State][] = [
    ["permission", "thinking"],
    ["permission", "idle"],
  ];
  for (const [triage, reviewer] of steps) {
    await setState(page, TRIAGE, triage);
    await setState(page, REVIEWER, reviewer);

    const pane = await showLive(page);
    for (const [s, state] of [
      [TRIAGE, triage],
      [REVIEWER, reviewer],
    ] as const) {
      await expect(
        pane.locator(`.al-row[data-handle="${s.handle}"] .al-dot [data-mark]`),
        `${s.handle} ${state} in Live agents`,
      ).toHaveAttribute("data-mark", STATES[state].mark);
    }

    await showWorkspaces(page);
    await expanded(false);
    await expect(rowMark).toHaveAttribute("data-mark", STATES.permission.mark);
    await expect(rowMark).toHaveAttribute("aria-label", STATES.permission.words);

    await expanded(true);
    for (const [s, state] of [
      [TRIAGE, triage],
      [REVIEWER, reviewer],
    ] as const) {
      await expect(nestedMark(s), `${s.handle} ${state} in Workspaces`).toHaveAttribute(
        "data-mark",
        STATES[state].mark,
      );
      await expect(nestedMark(s)).toHaveAttribute("aria-label", STATES[state].words);
    }
  }
});
