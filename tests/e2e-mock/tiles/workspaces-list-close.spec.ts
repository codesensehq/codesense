// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "@playwright/test";

import { activeTeamKey, slotShowsInItsProject } from "./fixtures/app-layout";

slotShowsInItsProject(test);

/**
 * Closing an open workspace from the Workspaces list, with tiles on (`?agents=team&tiles=on`), is
 * a deliberate stop: its agents and terminals end and its row moves under Closed. A leaf whose
 * agents are all idle closes at once from its ×; one with a working agent, or a parent with an
 * open workspace under it, asks first in a dialog that names every agent the close stops, the
 * working ones marked, and Cancel changes nothing. The other open workspaces keep their ⌘ numbers,
 * and a closed child stays nested under its closed parent.
 */

// The agents world's team and its repo, and its two story workspaces with their agents.
const TEAM_KEY = "acme/widgets:default";
const REPO = "acme/widgets";
const LOGIN = {
  id: "BUG-142",
  handles: ["BUG-142#lead", "BUG-142#repro", "BUG-142#dev", "BUG-142#qa"],
  sessions: ["sess-login-lead", "sess-login-repro", "sess-login-dev", "sess-login-qa"],
};
const NOTIFY = {
  id: "BUG-151",
  handles: ["BUG-151#triage", "BUG-151#spec", "BUG-142#crosscheck"],
  sessions: ["sess-notify-lead", "sess-notify-spec", "sess-login-crosscheck"],
};
/** The backend calls that end an agent or close a terminal. */
const ENDING =
  /^(terminal_close|terminal_kill|kill_session|end_unowned_terminal_session|dashboard_(stop|kill|end))/;

type MockWindow = Window & {
  __mockAgents: { setSession(sessionId: string, patch: Record<string, unknown>): void };
  __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> };
  __closeIpc: string[];
};

async function openList(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list.locator(`[data-workspace-row="${LOGIN.id}"]`)).toBeVisible();
  // Every backend call from now on.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__closeIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      w.__closeIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });
  return list;
}

const endingCalls = (page: Page) =>
  page.evaluate(
    (ending) =>
      (window as unknown as MockWindow).__closeIpc.filter((cmd) => new RegExp(ending).test(cmd)),
    ENDING.source,
  );

/** The session ids the host still runs. */
const liveSessions = (page: Page) =>
  page.evaluate(async () => {
    const w = window as unknown as MockWindow;
    const rows = (await w.__TAURI_INTERNALS__.invoke("dashboard_list_sessions", {})) as {
      sessionId: string;
      alive?: boolean;
    }[];
    return rows.filter((r) => r.alive !== false).map((r) => r.sessionId);
  });

/** Sets each session's state as the host projects it. */
const setStatus = (page: Page, sessions: string[], effectiveStatus: string) =>
  page.evaluate(
    ([sessions, effectiveStatus]) => {
      const w = window as unknown as MockWindow;
      for (const s of sessions) w.__mockAgents.setSession(s, { state: "running", effectiveStatus });
    },
    [sessions, effectiveStatus] as const,
  );

const openIds = (page: Page) =>
  page.evaluate(
    (teamKey) =>
      (window.__stores!.useViewerStore.getState().workspaces[teamKey] ?? []).map(
        (w: { id: string }) => w.id,
      ),
    TEAM_KEY,
  );

/** Each open row's jump number, by workspace. */
const jumpSlots = (list: Locator) =>
  list
    .locator("[data-workspace-row]:has([data-jump-slot])")
    .evaluateAll((els) =>
      Object.fromEntries(
        els.map((el) => [
          el.getAttribute("data-workspace-row"),
          el.querySelector("[data-jump-slot]")!.getAttribute("data-jump-slot"),
        ]),
      ),
    );

/** Whether workspace `id`'s row sits after the list's Closed heading. */
const underClosed = (page: Page, id: string) =>
  page.evaluate((ws) => {
    const tree = document.querySelector('[data-testid="workspaces-list"] [role="tree"]');
    const head = [...(tree?.children ?? [])].find(
      (el) => el.querySelector(":scope > span")?.textContent === "Closed",
    );
    const row = tree?.querySelector(`[data-workspace-row="${ws}"]`);
    return Boolean(
      head && row && head.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }, id);

/** Shows a row's agents and waits until each draws `mark`. */
async function agentsRead(list: Locator, id: string, handles: string[], mark: string) {
  const row = list.locator(`[data-workspace-row="${id}"]`);
  const show = row.getByRole("button", { name: /^Show .*'s tiles$/ });
  if (await show.count()) await show.click();
  for (const handle of handles.filter((h) => h.startsWith(`${id}#`)))
    await expect(
      list.locator(`button[data-agent-row="${handle}"] [data-mark]`).first(),
    ).toHaveAttribute("data-mark", mark);
}

async function clickClose(list: Locator, id: string) {
  const row = list.locator(`[data-workspace-row="${id}"]`);
  await row.hover();
  await row.getByRole("button", { name: /^Close / }).click();
}

const dialog = (page: Page) => page.getByTestId("workspace-close-confirm");

test("a leaf whose agents are all idle closes from its × at once, ending them; the others keep their numbers @p0", async ({
  page,
}) => {
  const list = await openList(page);
  await setStatus(page, LOGIN.sessions, "idle");
  await agentsRead(list, LOGIN.id, LOGIN.handles, "ready");
  const slotsBefore = await jumpSlots(list);
  expect(slotsBefore[LOGIN.id]).toBeTruthy();

  await clickClose(list, LOGIN.id);
  await expect.poll(() => openIds(page)).not.toContain(LOGIN.id);
  await expect(dialog(page)).toHaveCount(0);
  // Its agents end, and its row moves under Closed with no number.
  await expect.poll(() => liveSessions(page)).not.toContain(LOGIN.sessions[0]);
  for (const s of LOGIN.sessions) expect(await liveSessions(page)).not.toContain(s);
  const row = list.locator(`[data-workspace-row="${LOGIN.id}"]`);
  await expect(row).toHaveAttribute("data-state", "closed");
  await expect(row.locator("[data-jump-slot]")).toHaveCount(0);
  expect(await underClosed(page, LOGIN.id)).toBe(true);
  // The other open workspaces keep their numbers.
  const { [LOGIN.id]: _closed, ...others } = slotsBefore;
  expect(Object.keys(others).length).toBeGreaterThan(0);
  await expect.poll(() => jumpSlots(list)).toEqual(others);
});

test("a working agent asks first: Cancel changes nothing, confirming stops them all @p0", async ({
  page,
}) => {
  const list = await openList(page);
  await setStatus(page, [NOTIFY.sessions[0]], "thinking");
  await agentsRead(list, NOTIFY.id, NOTIFY.handles.slice(0, 1), "thinking");
  const before = await liveSessions(page);

  await clickClose(list, NOTIFY.id);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(`Close “${NOTIFY.id}”?`);
  const agents = dialog(page).getByTestId("workspace-close-agents");
  await expect(agents.locator("[data-closing-agent]")).toHaveCount(NOTIFY.handles.length);
  await expect(agents.locator(`[data-closing-agent="${NOTIFY.handles[0]}"]`)).toHaveAttribute(
    "data-busy",
    "true",
  );

  // Cancel: nothing ends, the row stays open.
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await openIds(page)).toContain(NOTIFY.id);
  expect(await endingCalls(page)).toEqual([]);
  expect(await liveSessions(page)).toEqual(before);
  await expect(list.locator(`[data-workspace-row="${NOTIFY.id}"]`)).toHaveAttribute(
    "data-state",
    "open",
  );

  // Confirmed: its agents end and it moves under Closed.
  await clickClose(list, NOTIFY.id);
  await dialog(page)
    .getByRole("button", { name: `Close and stop ${NOTIFY.handles.length} agents` })
    .click();
  await expect.poll(() => openIds(page)).not.toContain(NOTIFY.id);
  await expect.poll(() => liveSessions(page)).not.toContain(NOTIFY.sessions[0]);
  for (const s of NOTIFY.sessions) expect(await liveSessions(page)).not.toContain(s);
  await expect(list.locator(`[data-workspace-row="${NOTIFY.id}"]`)).toHaveAttribute(
    "data-state",
    "closed",
  );
  expect(await underClosed(page, NOTIFY.id)).toBe(true);
});

test("a parent with an open child asks first, names both workspaces' agents, and closes both, nesting kept @p0", async ({
  page,
}) => {
  const list = await openList(page);
  // Every agent idle: the open child alone makes it ask.
  await setStatus(page, [...LOGIN.sessions, ...NOTIFY.sessions], "idle");
  await page.evaluate(
    ([repo, parents]) =>
      window.__stores!.useViewerStore.getState().setWorkspaceParents(repo, parents),
    [REPO, { [NOTIFY.id]: LOGIN.id }] as const,
  );
  const child = list.locator(`[data-workspace-row="${NOTIFY.id}"]`);
  const show = list
    .locator(`[data-workspace-row="${LOGIN.id}"]`)
    .getByRole("button", { name: /^Show .*'s tiles$/ });
  if (await show.count()) await show.click();
  await expect(child).toHaveAttribute("data-depth", "1");
  await agentsRead(list, LOGIN.id, LOGIN.handles, "ready");

  await clickClose(list, LOGIN.id);
  await expect(dialog(page)).toBeVisible();
  const agents = dialog(page).getByTestId("workspace-close-agents");
  await expect(agents.locator("[data-closing-workspace]")).toHaveCount(2);
  for (const handle of [...LOGIN.handles, ...NOTIFY.handles])
    await expect(agents.locator(`[data-closing-agent="${handle}"]`)).toHaveCount(1);
  const total = LOGIN.handles.length + NOTIFY.handles.length;
  await dialog(page)
    .getByRole("button", { name: `Close and stop ${total} agents` })
    .click();

  await expect.poll(() => openIds(page)).not.toContain(LOGIN.id);
  expect(await openIds(page)).not.toContain(NOTIFY.id);
  for (const s of [...LOGIN.sessions, ...NOTIFY.sessions])
    await expect.poll(() => liveSessions(page)).not.toContain(s);
  // Both under Closed, the child still nested under its parent.
  const parent = list.locator(`[data-workspace-row="${LOGIN.id}"]`);
  await expect(parent).toHaveAttribute("data-state", "closed");
  expect(await underClosed(page, LOGIN.id)).toBe(true);
  if (await show.count()) await show.click();
  await expect(child).toHaveAttribute("data-state", "closed");
  await expect(child).toHaveAttribute("data-depth", "1");
  expect(await underClosed(page, NOTIFY.id)).toBe(true);
});
