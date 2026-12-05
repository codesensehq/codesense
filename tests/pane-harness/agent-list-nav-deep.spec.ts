// SPDX-License-Identifier: MIT
import { AGENT_LIST_PANE } from "./agent-list-fixtures";
import { test, expect, type PaneFixtures } from "./harness";

/**
 * The agent list as the left nav's Live tab mounts it: managers (agents outside any workspace) on
 * top with the workspaces they manage, the indent capped at three levels with an L4/L5 chip and a
 * dashed trunk below it, no "doing" column at 260 px or less, and the empty and error states.
 */
const TEAM = "fixture:dev";

interface Seat {
  name: string;
  ws: string | null;
  parent?: string;
  status?: string;
  offline?: boolean;
}

const SEATS: Seat[] = [
  { name: "Chief", ws: null },
  { name: "Lead A", ws: "wsA", parent: "Chief" },
  { name: "Lead B", ws: "wsB", parent: "Chief", status: "awaiting-answer" },
  { name: "Dev one", ws: "wsA", parent: "Lead A" },
  { name: "Dev two with a rather long name indeed", ws: "wsA", parent: "Dev one" },
  { name: "Dev three", ws: "wsA", parent: "Dev two with a rather long name indeed" },
  { name: "Dev four", ws: "wsA", parent: "Dev three", offline: true },
];

function world(seats: Seat[] = SEATS, width = 240): PaneFixtures {
  const handle = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const wsIds = [...new Set(seats.map((s) => s.ws).filter(Boolean))] as string[];
  const sessions = seats.map((s, i) => ({
    id: `s${i}`,
    sessionId: `s${i}`,
    handle: handle(s.name),
    kind: "cli",
    alive: true,
    state: s.offline ? "offline" : "running",
    effectiveStatus: s.status ?? "running",
    needsYouKind: s.status === "awaiting-answer" ? "question" : null,
    pendingAsk: s.status === "awaiting-answer" ? "Which branch?" : null,
    team: { org: "fixture", team: "dev" },
    machine: s.offline ? "Build box" : "This Mac",
    machineId: s.offline ? "build-1" : "local",
    model: "opus",
    rowNames: { primary: s.name, secondary: "Developer", full: s.name },
    displayName: s.name,
    searchText: s.name,
    subagents: 0,
    launchedBy: s.parent ? handle(s.parent) : null,
  }));
  const idOf = (name?: string) => {
    const at = seats.findIndex((s) => s.name === name);
    return at < 0 ? null : `r${at}`;
  };
  const refs = seats.map((s, i) => {
    const parent = seats.find((p) => p.name === s.parent);
    return {
      id: `r${i}`,
      sessionRef: `s${i}`,
      inboxRef: "counts:team:fixture/dev",
      teamKey: TEAM,
      parentId: idOf(s.parent),
      parentSource: s.parent ? "launcher" : null,
      order: i,
      workspaceRef: s.ws,
      workspaceRank: s.ws ? wsIds.indexOf(s.ws) : 99,
      workspace: s.ws
        ? { id: s.ws, label: `Work ${s.ws}`, kind: "story", sourceRepoSlug: "fixture/repo" }
        : null,
      crewParentId: parent && parent.ws === s.ws ? idOf(s.parent) : null,
      crewOrder: i,
      crewLead: !parent || parent.ws !== s.ws,
    };
  });
  return {
    title: "Agents",
    slotId: "dock",
    width,
    height: 640,
    sessions,
    inbox: [
      {
        id: "counts:team:fixture/dev",
        rowType: "counts",
        team: { org: "fixture", team: "dev" },
        humanUnread: 0,
        recipients: {},
        sessions: {},
        needsYouBySender: {},
      },
    ],
    topics: {
      agentList: [
        ...refs,
        {
          id: "agentList:state",
          rowType: "state",
          order: Number.MAX_VALUE,
          ready: true,
          pane: { workspaceOrder: { [TEAM]: wsIds } },
          homeTeam: TEAM,
          teamOrder: [TEAM],
          teamNames: { [TEAM]: { org: "fixture", team: "dev" } },
        },
      ],
      "ui:dock": [{ id: "ui:dock", arrange: "teams", folds: {}, selected: null, pins: {} }],
    },
  };
}

for (const width of [240, 280]) {
  test(`deep crew at ${width}px: level chips, dashed trunk, truncated names, no clipping`, async ({
    mountPane,
  }) => {
    const pane = await mountPane(AGENT_LIST_PANE, world(SEATS, width));
    await expect(pane.frame.locator(".al-row")).toHaveCount(SEATS.length);
    // Level 4 and 5 say so; shallower rows do not.
    await expect(pane.frame.locator(".al-lvl")).toHaveText(["L4", "L5"]);
    // The indent stops at three levels: the L4 and L5 rows share one inset.
    const inset = (handle: string) =>
      pane.frame
        .locator(`.al-row[data-handle='${handle}'] .al-main`)
        .evaluate((el) => (el as HTMLElement).style.paddingLeft);
    expect(await inset("dev-three")).toBe(await inset("dev-four"));
    expect(await inset("dev-two-with-a-rather-long-name-indeed")).not.toBe(
      await inset("dev-three"),
    );
    // Their trunk is dashed, and no connector leaves its row.
    const dashed = await pane.frame
      .locator(".al-tree[data-deep]")
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).borderLeftStyle));
    expect(dashed.length).toBeGreaterThan(0);
    expect(new Set(dashed)).toEqual(new Set(["dashed"]));
    const shallow = await pane.frame
      .locator(".al-tree:not([data-deep])")
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).borderLeftStyle));
    expect(shallow.length).toBeGreaterThan(0);
    expect(new Set(shallow)).toEqual(new Set(["solid"]));
    const clipped = await pane.frame.locator(".al-tree").evaluateAll((els) =>
      els
        .filter((el) => {
          const frame = el.ownerDocument.documentElement.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return box.left < frame.left || box.right > frame.right;
        })
        .map((el) => el.className),
    );
    expect(clipped).toEqual([]);
    // A long name truncates, and its tooltip holds the whole of it.
    const long = pane.frame.locator(".al-name", { hasText: "Dev two" });
    expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(long).toHaveAttribute("title", "Dev two with a rather long name indeed");
    // The doing column is gone at 260 px or less, and is there above it.
    const state = pane.frame.locator(".al-row[data-handle='dev-one'] .al-state");
    if (width <= 260) await expect(state).toBeHidden();
    else await expect(state).toBeVisible();
  });
}

test("an offline machine's row is dimmed and says offline, with the trunk at full ink", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, world(SEATS, 240));
  const row = pane.frame.locator(".al-row[data-handle='dev-four']");
  await expect(row).toHaveAttribute("data-offline", "");
  await expect(row.locator(".al-state")).toHaveText("Offline");
  const ink = await pane.frame
    .locator(".al-tree")
    .last()
    .evaluate((el) => getComputedStyle(el).opacity);
  expect(ink).toBe("1");
});

test("managers sit above the cards, and a chevron lists the workspaces they manage", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, world(SEATS, 300));
  await expect(pane.frame.getByText("No workspace", { exact: true })).toHaveCount(0);
  const manager = pane.frame.locator(".al-row[data-handle='chief']");
  await expect(manager).toBeVisible();
  const chiefTop = (await manager.boundingBox())!.y;
  const firstCard = (await pane.frame.locator(".al-ws-card").first().boundingBox())!.y;
  expect(chiefTop).toBeLessThan(firstCard);
  // A lane lead that lives in a workspace stays in that card, noting who launched it.
  await expect(pane.frame.locator(".al-row[data-handle='lead-a'] .al-from")).toHaveText(
    "from Chief",
  );
  const toggle = manager.getByRole("button", { name: /workspaces Chief manages/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(pane.frame.locator(".al-mw")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(pane.frame.locator(".al-mw")).toHaveCount(2);
  await expect(pane.frame.locator(".al-mw").first()).toContainText("Work wsA");
  await expect(pane.frame.locator(".al-mw").first()).toContainText("5 agents");
  // A chip jumps to its card.
  await pane.frame.locator(".al-mw").nth(1).click();
  await expect(pane.frame.locator(".al-ws-card", { hasText: "Work wsB" })).toBeInViewport();
  await toggle.click();
  await expect(pane.frame.locator(".al-mw")).toHaveCount(0);
});

test("the empty list says so and points at Agents", async ({ mountPane }) => {
  const w = world([], 268);
  const pane = await mountPane(AGENT_LIST_PANE, w);
  await expect(pane.frame.getByText("No agents running", { exact: true })).toBeVisible();
  await expect(pane.frame.getByText("Launch one from Agents.")).toBeVisible();
});

test("a list that cannot load says so and Try again loads it", async ({ page, mountPane }) => {
  await page.route("**/pane/**", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      "const cs = window.codesense,",
      `const first = { failed: false }; const sub = window.codesense.subscribe;
       window.codesense.subscribe = async (topic, ...a) => {
         if (topic === "agentList" && !first.failed) { first.failed = true; throw new Error("down"); }
         return sub.call(window.codesense, topic, ...a);
       }; const cs = window.codesense,`,
    );
    await route.fulfill({ response, body });
  });
  const pane = await mountPane(AGENT_LIST_PANE, world(SEATS, 268));
  await expect(pane.frame.getByText("Couldn't load agents", { exact: true })).toBeVisible();
  await pane.frame.getByRole("button", { name: "Try again" }).click();
  await expect(pane.frame.locator(".al-row")).toHaveCount(SEATS.length);
  await expect(pane.frame.getByText("Couldn't load agents")).toHaveCount(0);
});
