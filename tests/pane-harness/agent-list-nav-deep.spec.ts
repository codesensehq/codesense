// SPDX-License-Identifier: MIT
import { AGENT_LIST_PANE } from "./agent-list-fixtures";
import { test, expect, type PaneFixtures } from "./harness";

/**
 * The agent list as the left nav's Live tab and the dock mount it: one view. Agents outside any
 * workspace sit on top, with a chip for each workspace they manage; a section per workspace holds
 * the launch tree, its indent capped at three levels with an L4/L5 tag and a dashed trunk below
 * it, and no "doing" column at 260 px or less. Then the empty and error states.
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

interface WorldOptions {
  folds?: Record<string, boolean>;
  labels?: Record<string, string>;
}

function world(seats: Seat[] = SEATS, width = 240, options: WorldOptions = {}): PaneFixtures {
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
        ? {
            id: s.ws,
            label: options.labels?.[s.ws] ?? `Work ${s.ws}`,
            kind: "story",
            storyStatus: "in-progress",
            stageLabel: "In progress",
            sourceRepoSlug: "fixture/repo",
          }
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
      "ui:dock": [{ id: "ui:dock", folds: options.folds ?? {}, selected: null, pins: {} }],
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

/** Four workspaces, each with a lead launched by Chief: more than two chips. */
const MANY: Seat[] = [
  { name: "Chief", ws: null },
  ...["wsA", "wsB", "wsC", "wsD"].map((ws) => ({
    name: `Lead ${ws.slice(2)}`,
    ws,
    parent: "Chief",
  })),
];

const layers = (frame: import("@playwright/test").FrameLocator) =>
  frame.locator("body").evaluate(() => {
    const kit = (window as any).codesense.kit;
    return kit.icon("layers", { size: 12 }).innerHTML as string;
  });

test("one view: top agents first, then a section per workspace, and no arrangement to switch", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, world(SEATS, 300));
  const { frame } = pane;
  for (const gone of ["No workspace", "No manager"])
    await expect(frame.getByText(gone, { exact: true })).toHaveCount(0);
  await expect(frame.locator("#al-arrange")).toHaveCount(0);
  await frame.locator("#al-filter").click();
  await expect(frame.getByRole("radio", { name: /By (status|manager|team)/ })).toHaveCount(0);
  await frame.locator("#al-filter").click();
  const declared = JSON.parse(
    (await frame.locator('meta[name="codesense:commands"]').getAttribute("content"))!,
  );
  expect(declared.map((command: { id: string }) => command.id)).not.toContain("switch-arrangement");
  // The agent outside any workspace comes first, with no heading above it.
  const chief = frame.locator(".al-row[data-handle='chief']");
  const chiefTop = (await chief.boundingBox())!.y;
  const firstCard = (await frame.locator(".al-ws-card").first().boundingBox())!.y;
  expect(chiefTop).toBeLessThan(firstCard);
  await expect(frame.locator(".al-section")).toHaveCount(0);
  // Every section is a workspace and wears the Layers icon.
  await expect(frame.locator(".al-ws-card")).toHaveCount(2);
  const expected = await layers(frame);
  const icons = await frame
    .locator(".al-ws-head > svg.i")
    .evaluateAll((els) => els.map((el) => el.innerHTML));
  expect(icons).toEqual([expected, expected]);
  // A lead that lives in a workspace stays in its section; who launched it is in the tooltip.
  const lead = frame.locator(".al-row[data-handle='lead-a']");
  await expect(lead.locator(".al-from")).toHaveCount(0);
  await expect(frame.getByText(/^from /)).toHaveCount(0);
  await expect(lead.locator(".al-main")).toHaveAttribute("title", /Launched by Chief/);
  await expect(frame.locator(".al-wchips")).toHaveCount(1);
});

test("a top agent gets a chip per workspace it manages, and a chip opens its section", async ({
  mountPane,
}) => {
  const pane = await mountPane(
    AGENT_LIST_PANE,
    world(SEATS, 300, { folds: { "#ws-fold:fixture:dev|wsB": true } }),
  );
  const { frame } = pane;
  const chips = frame.locator(".al-row[data-handle='chief'] .al-wchip");
  await expect(chips).toHaveText(["Work wsA", "Work wsB"]);
  expect(
    await chips.evaluateAll((els) => els.map((el) => el.querySelector("svg")?.innerHTML)),
  ).toEqual([await layers(frame), await layers(frame)]);
  const card = frame.locator(".al-ws-card", { hasText: "Work wsB" });
  await expect(card).toHaveAttribute("data-closed", "");
  await chips.nth(1).click();
  await expect(card).not.toHaveAttribute("data-closed", "");
  await expect(card.locator(".al-ws-head")).toHaveAttribute("aria-expanded", "true");
  await expect(card).toBeInViewport();
  // The chip does not change which workspace a pane shows, and it is not a launch or a switch.
  expect((await pane.verbs()).filter((v) => v.verb === "gotoAgent")).toEqual([]);
});

test("beyond two chips a +N chip opens the rest as a menu", async ({ mountPane }) => {
  const pane = await mountPane(
    AGENT_LIST_PANE,
    world(MANY, 280, { folds: { "#ws-fold:fixture:dev|wsD": true } }),
  );
  const { frame } = pane;
  const row = frame.locator(".al-row[data-handle='chief']");
  await expect(row.locator(".al-wchip:not([data-more])")).toHaveText(["Work wsA", "Work wsB"]);
  const more = row.locator(".al-wchip[data-more]");
  await expect(more).toHaveText("+2");
  await more.click();
  const menu = frame.getByRole("menu", { name: "More workspaces" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Work wsC", "Work wsD"]);
  await pane.page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await more.click();
  await menu.getByRole("menuitem", { name: "Work wsD" }).click();
  await expect(menu).toHaveCount(0);
  const card = frame.locator(".al-ws-card", { hasText: "Work wsD" });
  await expect(card.locator(".al-ws-head")).toHaveAttribute("aria-expanded", "true");
  await expect(card).toBeInViewport();
});

for (const width of [240, 280])
  test(`chips stay inside the list at ${width}px`, async ({ mountPane }) => {
    const pane = await mountPane(
      AGENT_LIST_PANE,
      world(MANY, width, { labels: { wsA: "A workspace with a very long name indeed" } }),
    );
    const { frame } = pane;
    const edge = (await frame.locator("main").boundingBox())!;
    const boxes = await frame.locator(".al-row[data-handle='chief'] .al-wchip").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, text: el.textContent };
      }),
    );
    expect(boxes).toHaveLength(3);
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(edge.x);
      expect(box.right).toBeLessThanOrEqual(edge.x + edge.width);
    }
    // A cut name still shows whole in the chip's tooltip.
    await expect(frame.locator(".al-wchip", { hasText: "A workspace" })).toHaveAttribute(
      "title",
      "A workspace with a very long name indeed",
    );
  });

test("a section header gives the stage word up before it cuts the name, and always at 260px", async ({
  mountPane,
}) => {
  const long = "A story workspace with a rather long name";
  const seats: Seat[] = [
    { name: "Chief", ws: null },
    { name: "Lead S", ws: "wsS", parent: "Chief" },
    { name: "Lead L", ws: "wsL", parent: "Chief" },
  ];
  const labels = { wsS: "Short", wsL: long };
  const probe = async (frame: import("@playwright/test").FrameLocator) =>
    frame.locator(".al-ws-card").evaluateAll((cards) =>
      cards.map((card) => {
        const name = card.querySelector<HTMLElement>(".al-ws-name")!,
          title = card.querySelector<HTMLElement>(".al-ws-title")!,
          stage = card.querySelector<HTMLElement>(".al-ws-stage");
        const shown =
          !!stage &&
          getComputedStyle(stage).display !== "none" &&
          stage.getBoundingClientRect().bottom <= title.getBoundingClientRect().bottom + 0.5;
        return {
          name: name.textContent,
          cut: name.scrollWidth > name.clientWidth,
          shown,
          chars: name.getBoundingClientRect().width,
        };
      }),
    );
  const wide = await mountPane(AGENT_LIST_PANE, world(seats, 340, { labels }));
  const rows = await probe(wide.frame);
  // Room: the stage word shows beside a short name. No room: it is gone whole, never cut.
  expect(rows.find((r) => r.name === "Short")).toMatchObject({ cut: false, shown: true });
  for (const row of rows) if (row.cut) expect(row.shown).toBe(false);
  const narrow = await mountPane(AGENT_LIST_PANE, world(seats, 260, { labels }));
  for (const row of await probe(narrow.frame)) expect(row.shown).toBe(false);
});

test("an open section is in the foreground and a closed one is muted and dashed", async ({
  mountPane,
}) => {
  const pane = await mountPane(
    AGENT_LIST_PANE,
    world(SEATS, 300, { folds: { "#ws-fold:fixture:dev|wsB": true } }),
  );
  const look = (workspace: string) =>
    pane.frame.locator(".al-ws-card", { hasText: workspace }).evaluate((card) => {
      const style = (el: Element | null) => getComputedStyle(el!);
      return {
        name: style(card.querySelector(".al-ws-name")).color,
        icon: style(card.querySelector(".al-ws-head > svg.i")).color,
        outline: style(card).outlineStyle,
        dots: card.querySelectorAll(".mark, .al-dot, li").length,
      };
    });
  const open = await look("Work wsA"),
    closed = await look("Work wsB");
  expect(open.outline).toBe("none");
  expect(closed.outline).toBe("dashed");
  expect(closed.name).not.toBe(open.name);
  expect(closed.icon).not.toBe(open.icon);
  expect(closed.icon).toBe(closed.name);
});

test("a saved Manager or By status choice is ignored", async ({ mountPane }) => {
  const pane = await mountPane(AGENT_LIST_PANE, world(SEATS, 300));
  const shape = () =>
    pane.frame
      .locator("[data-row-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-row-id")));
  const before = await shape();
  for (const arrange of ["manager", "status"]) {
    await pane.writeUi({ arrange, folds: {}, pins: {}, selected: null });
    await expect.poll(shape).toEqual(before);
    await expect(pane.frame.getByText("By status", { exact: true })).toHaveCount(0);
  }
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
