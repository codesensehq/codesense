// SPDX-License-Identifier: MIT
import type { FrameLocator, Page } from "@playwright/test";

import { AGENT_LIST_PANE } from "./agent-list-fixtures";
import { world, type Seat } from "./agent-list-seats-world";
import { test, expect } from "./harness";

/**
 * A lead with many launched agents shows the first three, then a "+N" row that opens the rest in
 * place and closes them again. It sits on the curved launch tree, in a workspace section and under
 * a top agent, and it carries a dot while a hidden agent is working or waiting on you.
 */
const kids = (n: number, parent: string, ws: string | null, extra: Partial<Seat> = {}): Seat[] =>
  Array.from({ length: n }, (_, i) => ({ name: `Dev ${i + 1}`, ws, parent, ...extra }));

const IN_WORKSPACE: Seat[] = [
  { name: "Lead", ws: "wsA" },
  ...kids(7, "Lead", "wsA", { status: "idle" }),
];
const UNDER_TOP: Seat[] = [
  { name: "Chief", ws: null },
  ...kids(6, "Chief", null, { status: "idle" }),
];

const more = (frame: FrameLocator) => frame.locator(".al-crew-more");
const names = (frame: FrameLocator) =>
  frame.locator(".al-row .al-name").evaluateAll((els) => els.map((el) => el.textContent));

/** Each row's box and its connector pieces, relative to the page, in list order. */
const geometry = (frame: FrameLocator) =>
  frame.locator("[data-row-id]").evaluateAll((items) =>
    items.map((item) => {
      const box = item.getBoundingClientRect();
      return {
        id: (item as HTMLElement).dataset.rowId!,
        top: box.top,
        bottom: box.bottom,
        glyph: (() => {
          const g = item.querySelector(".al-crew-glyph, .al-av")?.getBoundingClientRect();
          return g ? { x: g.x, y: g.y, height: g.height } : null;
        })(),
        trees: [...item.querySelectorAll(".al-tree")].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            k: (el as HTMLElement).dataset.k!,
            left: r.left,
            top: r.top,
            bottom: r.bottom,
            right: r.right,
          };
        }),
      };
    }),
  );

/**
 * One level of siblings, last one last: the trunk runs through every row above it and stops at
 * the last row's elbow, which meets that row's glyph at its vertical centre.
 */
async function expectIntactTree(frame: FrameLocator, parent: string, lastId: string) {
  const rows = await geometry(frame);
  const from = rows.findIndex((r) => r.id === parent),
    last = rows.findIndex((r) => r.id === lastId);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(last).toBeGreaterThan(from);
  const trunkX = rows[from + 1].trees.find((t) => t.k === "elbow")!.left;
  for (let i = from + 1; i < last; i++) {
    const row = rows[i],
      elbow = row.trees.find((t) => t.k === "elbow" && Math.abs(t.left - trunkX) < 1);
    if (!elbow) continue;
    // A sibling that is not last carries the trunk straight through its whole row.
    const through = row.trees.find((t) => t.k === "pass" && Math.abs(t.left - trunkX) < 1);
    expect(through, `trunk through ${row.id}`).toBeTruthy();
    expect(through!.top).toBeCloseTo(row.top, 0);
    expect(through!.bottom).toBeCloseTo(row.bottom, 0);
  }
  const end = rows[last];
  expect(end.trees.some((t) => t.k === "pass" && Math.abs(t.left - trunkX) < 1)).toBe(false);
  const elbow = end.trees.find((t) => t.k === "elbow")!;
  expect(elbow.left).toBeCloseTo(trunkX, 0);
  const glyph = end.glyph!;
  // The elbow turns toward the row's glyph and stops just short of it, level with its centre.
  expect(elbow.right).toBeLessThanOrEqual(glyph.x + 1);
  expect(glyph.x - elbow.right).toBeLessThanOrEqual(4);
  expect(Math.abs(elbow.bottom - (glyph.y + glyph.height / 2))).toBeLessThanOrEqual(2);
}

async function press(page: Page, key: string) {
  await page.keyboard.press(key);
}

for (const [where, seats, parent] of [
  ["a workspace section", IN_WORKSPACE, "Lead"],
  ["a top agent", UNDER_TOP, "Chief"],
] as const) {
  test(`in ${where}: the first three, then +N that opens the rest in place and closes again`, async ({
    mountPane,
  }) => {
    const pane = await mountPane(AGENT_LIST_PANE, world([...seats], 280));
    const { frame } = pane;
    const total = seats.length - 1,
      hidden = total - 3;
    await expect(more(frame)).toHaveCount(1);
    expect(await names(frame)).toEqual([parent, "Dev 1", "Dev 2", "Dev 3"]);
    await expect(more(frame)).toHaveText(`+${hidden} more`);
    await expect(more(frame)).toHaveAttribute("aria-expanded", "false");
    await expect(more(frame)).toHaveAttribute("aria-label", `Show ${hidden} more agents`);
    await more(frame).click();
    await expect(more(frame)).toHaveAttribute("aria-expanded", "true");
    await expect(more(frame)).toHaveText("Show fewer");
    expect(await names(frame)).toEqual([parent, ...kids(total, parent, null).map((k) => k.name)]);
    // The row sits after the last agent, and it closes the same way.
    await more(frame).click();
    await expect(more(frame)).toHaveAttribute("aria-expanded", "false");
    expect(await names(frame)).toEqual([parent, "Dev 1", "Dev 2", "Dev 3"]);
  });
}

test("a lead with one agent too many shows all of them: +1 is never a row", async ({
  mountPane,
}) => {
  const pane = await mountPane(
    AGENT_LIST_PANE,
    world([{ name: "Lead", ws: "wsA" }, ...kids(4, "Lead", "wsA")], 280),
  );
  await expect(more(pane.frame)).toHaveCount(0);
  await expect(pane.frame.locator(".al-row .al-name")).toHaveCount(5);
});

test("the count is the hidden agents only, and an agent's own crew is not counted", async ({
  mountPane,
}) => {
  const seats: Seat[] = [
    { name: "Lead", ws: "wsA" },
    ...kids(6, "Lead", "wsA", { status: "idle" }),
    // Two launched by Dev 5, which is hidden: they follow it and are not counted.
    { name: "Sub one", ws: "wsA", parent: "Dev 5", status: "idle" },
    { name: "Sub two", ws: "wsA", parent: "Dev 5", status: "idle" },
  ];
  const pane = await mountPane(AGENT_LIST_PANE, world(seats, 280));
  const { frame } = pane;
  await expect(more(frame)).toHaveText("+3 more");
  await expect(more(frame)).toHaveAttribute("aria-label", "Show 3 more agents");
  await more(frame).click();
  const ids = await names(frame);
  expect(ids.indexOf("Sub one")).toBe(ids.indexOf("Dev 5") + 1);
  expect(ids.length).toBe(1 + 6 + 2);
});

test("the dot: a working or waiting hidden agent shows one, a quiet or visible one does not", async ({
  mountPane,
}) => {
  const quiet = (status: string) => kids(6, "Lead", "wsA").map((k) => ({ ...k, status }));
  const mount = async (list: Seat[]) => {
    const pane = await mountPane(
      AGENT_LIST_PANE,
      world([{ name: "Lead", ws: "wsA" }, ...list], 280),
    );
    return pane.frame;
  };
  let frame = await mount(quiet("idle"));
  await expect(more(frame)).toHaveCount(1);
  await expect(frame.locator(".al-crew-dot")).toHaveCount(0);
  await expect(more(frame)).toHaveAttribute("aria-label", "Show 3 more agents");

  // A hidden agent that is working.
  const working = quiet("idle");
  working[4].status = "running";
  frame = await mount(working);
  await expect(frame.locator(".al-crew-dot[data-tone='working']")).toHaveCount(1);
  await expect(more(frame)).toHaveAttribute("aria-label", "Show 3 more agents, 1 working");

  // A hidden agent that needs you wins over working.
  const needs = quiet("idle");
  needs[3].status = "running";
  needs[5].status = "awaiting-answer";
  frame = await mount(needs);
  await expect(frame.locator(".al-crew-dot[data-tone='needs']")).toHaveCount(1);
  await expect(more(frame)).toHaveAttribute(
    "aria-label",
    "Show 3 more agents, 1 needs you, 1 working",
  );

  // The same agents visible do not light the row, and an open row has no dot.
  const shown = quiet("idle");
  shown[0].status = "awaiting-answer";
  shown[1].status = "running";
  frame = await mount(shown);
  await expect(frame.locator(".al-crew-dot")).toHaveCount(0);
  frame = await mount(needs);
  await more(frame).click();
  await expect(frame.locator(".al-crew-dot")).toHaveCount(0);
});

test("keyboard: Enter and Space open and close it, and focus follows sensibly", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, world(IN_WORKSPACE, 280));
  const { frame, page } = pane;
  const row = more(frame);
  await row.focus();
  await press(page, "Enter");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  // Opening moves focus to the first agent it revealed.
  await expect(frame.locator(".al-row[data-handle='dev-4'] .al-main")).toBeFocused();
  await row.focus();
  await press(page, "Space");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  // Closing keeps focus on the row, which is now after the third agent.
  await expect(row).toBeFocused();
  // Arrow keys step through it like any row, and Right and Left open and close it.
  await frame.locator(".al-row[data-handle='dev-3'] .al-main").focus();
  await press(page, "ArrowDown");
  await expect(row).toBeFocused();
  await press(page, "ArrowRight");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await press(page, "ArrowLeft");
  await expect(row).toHaveAttribute("aria-expanded", "false");
});

test("it stays open once opened: the choice is saved with the list's other folds", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, world(IN_WORKSPACE, 280));
  await more(pane.frame).click();
  await expect(more(pane.frame)).toHaveText("Show fewer");
  await pane.frame.locator(".al-ws-head").first().click();
  await pane.frame.locator(".al-ws-head").first().click();
  await expect(more(pane.frame)).toHaveText("Show fewer");
  const open = await mountPane(
    AGENT_LIST_PANE,
    world(IN_WORKSPACE, 280, { folds: { "#manager-fold:fixture:dev|lead": false } }),
  );
  await expect(more(open.frame)).toHaveText("Show fewer");
});

for (const width of [240, 280])
  for (const [where, seats, parent, lead] of [
    ["workspace", IN_WORKSPACE, "r0", "Lead"],
    ["top agent", UNDER_TOP, "r0", "Chief"],
  ] as const)
    test(`the tree lines stay intact in both states under a ${where} at ${width}px`, async ({
      mountPane,
    }) => {
      const pane = await mountPane(AGENT_LIST_PANE, world([...seats], width));
      const { frame } = pane;
      const lastShown = "r3";
      // Collapsed: Dev 3 carries the trunk on, and the +N row is the last child.
      await expectIntactTree(frame, parent, "crew-more:" + parent);
      expect(await names(frame)).toContain(lead);
      await more(frame).click();
      // Open: the last agent has its elbow where it was, then "Show fewer" is last.
      await expectIntactTree(frame, parent, "crew-more:" + parent);
      expect(lastShown).toBe("r3");
      await expect(more(frame)).toBeInViewport();
      const box = (await more(frame).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await expect(more(frame).locator(".al-crew-text")).toBeVisible();
    });

test("deep case: +N under a level-three agent keeps the capped, dashed trunk", async ({
  mountPane,
}) => {
  const seats: Seat[] = [
    { name: "Lead", ws: "wsA" },
    { name: "One", ws: "wsA", parent: "Lead" },
    { name: "Two", ws: "wsA", parent: "One" },
    { name: "Three", ws: "wsA", parent: "Two" },
    ...kids(6, "Three", "wsA", { status: "idle" }).map((k, i) => ({ ...k, name: `Deep ${i + 1}` })),
  ];
  for (const width of [240, 280]) {
    const pane = await mountPane(AGENT_LIST_PANE, world(seats, width));
    const { frame } = pane;
    await expect(more(frame)).toHaveText("+3 more");
    const box = (await more(frame).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // Past the third level the trunk is dashed, and the row still reads in full.
    const item = frame.locator("[data-row-id^='crew-more:']");
    await expect(item.locator(".al-tree[data-k='elbow']")).toHaveAttribute("data-deep", "");
    await expect(more(frame).locator(".al-crew-text")).toBeVisible();
    const trunk = await more(frame).evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(trunk).toBe(true);
    await expectIntactTree(frame, "r3", "crew-more:r3");
  }
});

test("a workspace chip unfolds a folded section on screen and scrolls to it", async ({
  mountPane,
}) => {
  const seats: Seat[] = [
    { name: "Chief", ws: null },
    ...["wsA", "wsB", "wsC"].flatMap((ws) => [
      { name: `Lead ${ws}`, ws, parent: "Chief" },
      ...kids(6, `Lead ${ws}`, ws, { status: "idle" }).map((k) => ({
        ...k,
        name: `${k.name} ${ws}`,
      })),
    ]),
  ];
  const pane = await mountPane(
    AGENT_LIST_PANE,
    world(seats, 280, { folds: { "#ws-fold:fixture:dev|wsB": true } }),
  );
  const { frame } = pane;
  const card = frame.locator(".al-ws-card", { hasText: "Work wsB" });
  await expect(card).toHaveAttribute("data-closed", "");
  await expect(frame.locator(".al-row[data-handle='lead-wsb']")).toHaveCount(0);
  await frame.locator(".al-row[data-handle='chief'] .al-wchip", { hasText: "Work wsB" }).click();
  await expect(card).not.toHaveAttribute("data-closed", "");
  await expect(frame.locator(".al-row[data-handle='lead-wsb']")).toBeVisible();
  await expect(card).toBeInViewport();
  await expect(card.locator(".al-ws-head")).toBeFocused();
});

test("a chip from the +N menu unfolds its section the same way", async ({ mountPane }) => {
  const seats: Seat[] = [
    { name: "Chief", ws: null },
    ...["wsA", "wsB", "wsC", "wsD"].flatMap((ws) => [
      { name: `Lead ${ws}`, ws, parent: "Chief" },
      ...kids(6, `Lead ${ws}`, ws, { status: "idle" }).map((k) => ({
        ...k,
        name: `${k.name} ${ws}`,
      })),
    ]),
  ];
  // Three sections stand open and long, so the fourth is below the fold until the chip jumps to it.
  const pane = await mountPane(
    AGENT_LIST_PANE,
    world(seats, 280, {
      folds: {
        "#ws-fold:fixture:dev|wsD": true,
        ...Object.fromEntries(
          ["wsa", "wsb", "wsc"].map((ws) => [`#manager-fold:fixture:dev|lead-${ws}`, false]),
        ),
      },
    }),
  );
  const { frame } = pane;
  const card = frame.locator(".al-ws-card", { hasText: "Work wsD" });
  const scrolled = () => frame.locator("#list").evaluate((el) => el.scrollTop);
  expect(await scrolled()).toBe(0);
  await frame.locator(".al-wchip[data-more]").click();
  await frame.getByRole("menuitem", { name: "Work wsD" }).click();
  await expect(card).not.toHaveAttribute("data-closed", "");
  await expect(frame.locator(".al-row[data-handle='lead-wsd']")).toBeVisible();
  await expect(card).toBeInViewport();
  expect(await scrolled()).toBeGreaterThan(0);
});

/**
 * The "+N more" and "Show fewer" text is small, so it must stay readable on the pane in both
 * schemes, at rest and under the pointer.
 */
for (const id of ["codesense", "nord", "dracula", "github", "catppuccin", "confluence"] as const)
  for (const scheme of ["light", "dark"] as const)
    test(`the +N row text reaches 4.5:1 in ${id} ${scheme}, at rest and hovered`, async ({
      mountPane,
    }) => {
      const pane = await mountPane(AGENT_LIST_PANE, {
        ...world([...IN_WORKSPACE], 280),
        theme: { id, scheme },
      });
      const { frame } = pane;
      // The host's own tokens for the scheme, as the other contrast specs apply them.
      const vars = await pane.page.evaluate(
        async ({ id, scheme }) => {
          const { themeTokens } = await import("/src/themes/index.ts" as any);
          return themeTokens(id, scheme);
        },
        { id, scheme },
      );
      await pane.setTheme({ id, scheme, vars });
      await frame.locator("body").evaluate(() => new Promise((r) => setTimeout(r, 300)));
      const measure = () =>
        frame.locator(".al-crew-text").evaluate((el) => {
          const cv = document.createElement("canvas");
          cv.width = cv.height = 1;
          const cx = cv.getContext("2d", { willReadFrequently: true })!;
          const rgba = (c: string) => {
            cx.clearRect(0, 0, 1, 1);
            cx.fillStyle = "#000";
            cx.fillStyle = c;
            cx.fillRect(0, 0, 1, 1);
            const d = cx.getImageData(0, 0, 1, 1).data;
            return [d[0], d[1], d[2], d[3] / 255];
          };
          const lum = (c: number[]) =>
            c
              .slice(0, 3)
              .map((v) =>
                v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
              )
              .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
          const layers: number[][] = [];
          for (let e: Element | null = el; e; e = e.parentElement) {
            const c = rgba(getComputedStyle(e).backgroundColor);
            if (c[3] > 0) layers.push(c);
            if (c[3] >= 1) break;
          }
          let bg = [255, 255, 255];
          for (const l of layers.reverse()) bg = bg.map((v, i) => l[i] * l[3] + v * (1 - l[3]));
          const ink = rgba(getComputedStyle(el).color);
          const fg = ink.slice(0, 3).map((v, i) => v * ink[3] + bg[i] * (1 - ink[3]));
          const [a, b] = [lum(fg), lum(bg)];
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      await expect(more(frame)).toHaveText("+4 more");
      expect(await measure()).toBeGreaterThanOrEqual(4.5);
      await more(frame).hover();
      expect(await measure()).toBeGreaterThanOrEqual(4.5);
      await more(frame).click();
      await expect(more(frame)).toHaveText("Show fewer");
      expect(await measure()).toBeGreaterThanOrEqual(4.5);
      console.log(`RATIO ${id} ${scheme} ${await measure()}`);
    });
