// SPDX-License-Identifier: MIT
// The driver never moves the person's view: an agent acting on a target out of view scrolls
// nothing, and an agent's own scroll waits while the person's hand is in the tile. Real browser
// input, so the person's wheel is a trusted event.
import { expect, test, type MountedPane } from "./harness";

const PANE = "tests/pane-harness/fixtures/drive-scroll.html";

type Node = { ref: string; name?: string; text?: string; children?: Node[] };
const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);

async function refOf(pane: MountedPane, name: string): Promise<string> {
  const read = await pane.drive({ kind: "snapshot" });
  if (!read.ok) throw new Error(read.error ?? "no answer");
  const node = flat(read.result.elements).find((n) => n.name === name);
  if (!node) throw new Error(`no element ${name}`);
  return node.ref;
}
const act = async (pane: MountedPane, op: Record<string, unknown>) => {
  const answer = await pane.drive({ kind: "act", ...op });
  if (!answer.ok) throw new Error(answer.error ?? "no answer");
  return answer.result;
};
const listTop = (pane: MountedPane) => pane.frame.locator("#rows").evaluate((el) => el.scrollTop);
const pageTop = (pane: MountedPane) =>
  pane.frame.evaluate(() => (document.scrollingElement ?? document.documentElement).scrollTop);

async function fast(pane: MountedPane) {
  await pane.frame.evaluate(() => {
    (window as any).__codesenseDriverTiming = { highlightMs: 0, settleMs: 0, charMs: 0 };
  });
}

/** Whether row `name` sits inside the list's visible box. */
const rowInView = (pane: MountedPane, name: string) =>
  pane.frame.locator("#rows").evaluate((list, name) => {
    const b = [...list.querySelectorAll("button")].find((x) => x.textContent === name)!;
    const l = list.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    return r.top >= l.top && r.bottom <= l.bottom;
  }, name);

test("an agent's click on a row out of view brings it into the list's view, never the page", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE);
  await fast(pane);
  expect(await listTop(pane)).toBe(0);
  expect(await act(pane, { action: "click", ref: await refOf(pane, "Row 50") })).toMatchObject({
    status: "ok",
  });
  await expect(pane.frame.locator("#clicked")).toHaveText("Row 50");
  // The tile is on screen: the list glides to the row, inside the tile; the page never moves.
  await expect.poll(() => rowInView(pane, "Row 50")).toBe(true);
  expect(await pageTop(pane)).toBe(0);
});

test("show points the person at a row: into view and outlined, with no click", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE);
  await fast(pane);
  expect(await act(pane, { action: "show", ref: await refOf(pane, "Row 40") })).toMatchObject({
    status: "ok",
    target: { name: "Row 40" },
  });
  await expect.poll(() => rowInView(pane, "Row 40")).toBe(true);
  await expect(pane.frame.locator("#clicked")).toHaveText("");
  expect(await pageTop(pane)).toBe(0);
});

test("an agent's scroll waits while the person works in the tile, then moves only the list", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE);
  await fast(pane);
  const row = await refOf(pane, "Row 40");

  // The person's own wheel in the list: their hand is in the tile.
  const box = (await pane.frame.locator("#rows").boundingBox())!;
  await pane.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await pane.page.mouse.wheel(0, 56);
  await expect.poll(() => listTop(pane)).toBeGreaterThan(0);
  const theirs = await listTop(pane);

  expect(await act(pane, { action: "scroll", ref: row, mayDrive: true })).toMatchObject({
    status: "yielded",
    reason: "person-active",
  });
  expect(await listTop(pane)).toBe(theirs);

  // Once their hand has rested, the agent's scroll centres the row in the list alone.
  await pane.page.waitForTimeout(2_100);
  expect(await act(pane, { action: "scroll", ref: row, mayDrive: true })).toMatchObject({
    status: "ok",
  });
  await expect.poll(() => listTop(pane)).toBeGreaterThan(theirs);
  expect(await pageTop(pane)).toBe(0);
  const seen = await pane.frame.locator("#rows").evaluate((list) => {
    const b = [...list.querySelectorAll("button")].find((x) => x.textContent === "Row 40")!;
    const l = list.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    return r.top >= l.top && r.bottom <= l.bottom;
  });
  expect(seen).toBe(true);
});

test("an agent the person is not talking to cannot scroll the tile", async ({ mountPane }) => {
  const pane = await mountPane(PANE);
  await fast(pane);
  expect(await act(pane, { action: "scroll", ref: await refOf(pane, "Row 40") })).toMatchObject({
    status: "refused",
    reason: "not-talking-to",
  });
  expect(await act(pane, { action: "scroll", direction: "down" })).toMatchObject({
    status: "refused",
    reason: "not-talking-to",
  });
  expect(await listTop(pane)).toBe(0);
  expect(await pageTop(pane)).toBe(0);
});
