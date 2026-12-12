// SPDX-License-Identifier: MIT
// View actions (`tile_act`) through the real host path: the main window's bridge finds the open
// tile by its frame id, the viewer posts the action into the frame, and the page's
// `codesense.app.onAction` handler answers. The engine's own checks (declared action, argument
// types, scope) run in Rust before this path and are tested there.
import { expect, test } from "./harness";

const PANE = "tests/pane-harness/fixtures/app-tile.html";

test("a declared action runs its handler, which republishes its view", async ({ mountPane }) => {
  const pane = await mountPane(PANE);
  expect(await pane.act("fixture.filter", { query: "unread" })).toEqual({ ok: true });
  await expect(pane.frame.locator("#filter")).toHaveText("unread");
  await expect
    .poll(async () => (await pane.verbs()).filter((v) => v.verb === "app.view").at(-1)?.args)
    .toMatchObject({ state: { filter: "unread" } });
});

test("an action with no handler, and a handler that throws, are refused with their reason", async ({
  mountPane,
}) => {
  const pane = await mountPane(PANE);
  expect(await pane.act("fixture.unknown")).toEqual({
    ok: false,
    error: "this tile does not handle fixture.unknown",
  });
  expect(await pane.act("fixture.fail")).toEqual({ ok: false, error: "nothing to open" });
  await expect(pane.frame.locator("#filter")).toHaveText("all");
});

test("a handler that takes more than 5 s is refused with timeout", async ({ mountPane }) => {
  test.slow();
  const pane = await mountPane(PANE);
  expect(await pane.act("fixture.slow")).toEqual({ ok: false, error: "timeout" });
});
