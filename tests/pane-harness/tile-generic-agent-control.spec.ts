// SPDX-License-Identifier: MIT
// Generic agent control through the real host path: the main window's bridge finds the open
// tile by its frame id, the viewer posts the tile driver op into the frame, and the injected
// driver reads or acts and answers. The tile below declares NO view actions. The engine's own
// checks (params, scope, the confirm policy and its audit, verb attribution) run in Rust before
// this path and are tested there.
import { expect, test, type MountedPane } from "./harness";

const PANE = "tests/pane-harness/fixtures/drive-app.html";

type Node = {
  ref: string;
  role: string;
  name?: string;
  text?: string;
  value?: string;
  confirm?: true;
  untrusted?: true;
  children?: Node[];
};
const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);

async function elements(pane: MountedPane): Promise<Node[]> {
  const read = await pane.drive({ kind: "snapshot" });
  if (!read.ok) throw new Error(read.error ?? "no answer");
  return flat(read.result.elements);
}
const named = (nodes: Node[], name: string) => {
  const node = nodes.find((n) => n.name === name || n.text === name);
  if (!node) throw new Error(`no element ${name} in ${JSON.stringify(nodes.map((n) => n.name))}`);
  return node;
};
const act = async (pane: MountedPane, op: Record<string, unknown>) => {
  const answer = await pane.drive({ kind: "act", ...op });
  if (!answer.ok) throw new Error(answer.error ?? "no answer");
  return answer.result;
};

/** Specs stay fast: no outline pause or paced typing unless a spec wants them. */
async function fast(pane: MountedPane) {
  await pane.frame.evaluate(() => {
    (window as any).__codesenseDriverTiming = {
      highlightMs: 0,
      charMs: 0,
      longTextMs: 0,
      settleMs: 30,
    };
  });
}

const APP_CALLS = {
  "tasks.archive": [{ results: [{ status: "ok", result: { archived: true } }] }],
};

test("an agent reads elements, types a search, clicks a row, and the verb it triggers is gated", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE, { appCalls: APP_CALLS, confirm: ["app.call"] });
  await fast(pane);
  const seen = await elements(pane);
  expect(named(seen, "Tasks")).toMatchObject({ role: "heading" });
  expect(named(seen, "Tasks").untrusted).toBeUndefined();
  expect(named(seen, "Water the office plants")).toMatchObject({ role: "option", untrusted: true });
  // The password is never read.
  expect(JSON.stringify(seen)).not.toContain("not-for-agents");
  expect(named(seen, "Password").value).toBe("[redacted]");

  const searched = await act(pane, {
    action: "type",
    ref: named(seen, "Search tasks").ref,
    text: "invoice",
  });
  expect(searched).toMatchObject({ status: "ok", typed: 7 });
  await expect(pane.frame.locator("#rows li")).toHaveCount(2);
  const rows = flat(searched.elements).filter((n: Node) => n.role === "option");
  expect(rows.map((n: Node) => n.name)).toEqual([
    "Order invoice paper",
    "Send the invoice to Example Co",
  ]);

  const clicked = await act(pane, { action: "click", ref: rows[1].ref });
  expect(clicked).toMatchObject({ status: "ok", target: { role: "option" } });
  await expect(pane.frame.locator("#detail")).toHaveText("Open: Send the invoice to Example Co");
  // The verb the click made the page call went to the verb gate, which held it for the person.
  await expect.poll(async () => (await pane.verbs()).map((v) => v.verb)).toContain("app.call");
  await expect(pane.page.getByTestId("verb-confirmation")).toBeVisible();
  const ran = () =>
    pane.page.evaluate(() =>
      ((window as any).calls as [string, unknown][]).filter((c) => c[0] === "app_call"),
    );
  expect(await ran()).toHaveLength(0);
  await pane.page.getByTestId("verb-confirmation-cancel").click();
  await expect(pane.frame.locator("#archived")).toHaveText("Not archived");
  expect(await ran()).toHaveLength(0);
});

test("a stale ref is refused, never guessed", async ({ mountPane }) => {
  const pane = await mountPane(PANE);
  await fast(pane);
  const seen = await elements(pane);
  const plants = named(seen, "Water the office plants").ref;
  await act(pane, { action: "type", ref: named(seen, "Search tasks").ref, text: "room" });
  expect(await act(pane, { action: "click", ref: plants })).toEqual({
    status: "stale",
    message: "stale: re-read",
  });
  await expect(pane.frame.locator("#detail")).toHaveText("Nothing open");
});

test("a confirm control is flagged and untouched until the engine's policy clears it", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE);
  await fast(pane);
  const approve = named(await elements(pane), "Approve");
  expect(approve.confirm).toBe(true);
  expect(await act(pane, { action: "click", ref: approve.ref })).toMatchObject({
    status: "confirm",
    target: { name: "Approve", request: "request-1" },
  });
  await expect(pane.frame.locator("#approved")).toHaveText("");
  const cleared = await act(pane, { action: "click", ref: approve.ref, confirmAllowed: true });
  expect(cleared.status).toBe("ok");
  await expect(pane.frame.locator("#approved")).toHaveText("Approved");
});

test("typing is paced and outlined; the person typing mid-fill makes the agent yield", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE);
  // Real pacing for the fill, so the person can cut in.
  await pane.frame.evaluate(() => {
    (window as any).__codesenseDriverTiming = { highlightMs: 50, charMs: 60, settleMs: 0 };
  });
  const subject = named(await elements(pane), "Subject");
  const text = "Quarterly planning notes for the whole team";
  const filling = act(pane, { action: "type", ref: subject.ref, text });
  // The outline the driver draws, inside the frame, while it works.
  await expect(pane.frame.locator("[data-cs-agent-overlay]")).toHaveCount(1);
  const field = pane.frame.locator("#subject");
  await expect.poll(() => field.inputValue()).toMatch(/^Quarter/);
  // The person clicks into the field and types: real, trusted input.
  await field.click();
  await pane.page.keyboard.type(" by Ada");
  const answer = await filling;
  expect(answer).toMatchObject({ status: "yielded", reason: "person-editing" });
  expect(answer.typed).toBeLessThan(text.length);
  // The person's words are there, wherever their caret was, around exactly what the agent typed.
  const value = await field.inputValue();
  expect(value).toContain(" by Ada");
  expect(value.replace(" by Ada", "")).toBe(text.slice(0, answer.typed));
  // Nothing the agent does afterwards touches the person's text.
  await pane.page.waitForTimeout(300);
  expect(await field.inputValue()).toBe(value);
  await expect(pane.frame.locator("[data-cs-agent-overlay]")).toHaveCount(0);
});

test("instant pace fills at once, and select and press work by ref", async ({ mountPane }) => {
  const pane = await mountPane(PANE);
  await pane.frame.evaluate(() => {
    (window as any).__codesenseDriverTiming = { highlightMs: 0, settleMs: 0, charMs: 500 };
  });
  const to = named(await elements(pane), "To");
  const started = Date.now();
  expect(
    await act(pane, { action: "type", ref: to.ref, text: "team@example.com", pace: "instant" }),
  ).toMatchObject({ status: "ok", typed: 16 });
  expect(Date.now() - started).toBeLessThan(3_000);
  await expect(pane.frame.locator("#to")).toHaveValue("team@example.com");
  const pressed = await act(pane, { action: "press", ref: to.ref, key: "Tab" });
  expect(pressed.status).toBe("ok");
  expect(await pane.frame.evaluate(() => document.activeElement?.id)).toBe("subject");
});
