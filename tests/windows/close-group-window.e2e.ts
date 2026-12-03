// SPDX-License-Identifier: MIT
/**
 * Closing a window that shows a workspace or group (a shell window) runs the close round: a
 * clean window returns its items to `main` and closes; one with an unsaved file tile stays.
 *
 * The dirty row is skipped: a dirty file tile needs a tile host mounted in the satellite, which
 * this build's driver cannot seed. The Vitest rows hold it meanwhile
 * (`return-check.tiles.test.ts`, `window-dirty.test.ts`).
 */
import { browser, expect } from "@wdio/globals";

import { closeWindowAndWait, freshId, invoke, MAIN, open, seed } from "./lib/driver";
import { call } from "./lib/terminal";

const SKIPPED = "the driver cannot mount a tile host in a satellite in this build";

interface Row {
  label: string;
}

/** The labels `window_list` shows to the current window. */
async function listed(): Promise<string[]> {
  const rows = await call("window_list", {});
  return (rows as Row[]).map((row) => row.label);
}

describe("closing a window that shows a group", () => {
  const tile = {
    kind: "tile",
    team: "root:windows-e2e",
    id: `doc:root:windows-e2e/${freshId("close")}.md`,
  };
  let label = "";

  before(async () => {
    await seed();
    label = await open({ id: freshId("close") });
    // The satellite becomes a shell window the way an open in a new window makes one: `main`
    // gives it its repo, then a Layout, and the tile moves to it.
    await browser.switchToWindow(MAIN);
    const own = await invoke("window_get_slice", { label: MAIN });
    const repo = (own as { ok: boolean; value?: { repo: string | null } }).value?.repo;
    if (!repo) throw new Error(`main has no repo to give ${label}: ${JSON.stringify(own)}`);
    await call("window_set_repo", { label, repo });
    await call("window_set_layout", { label, layoutRef: `${repo}:${freshId("group")}` });
    await call("window_move_item", { key: tile, to: label });
  });

  after(async () => {
    if (label && (await browser.getWindowHandles()).includes(label)) {
      await browser.switchToWindow(label);
      await closeWindowAndWait();
    }
  });

  it("holds its tile as a shell window", async () => {
    await browser.switchToWindow(MAIN);
    const own = await invoke("window_get_slice", { label });
    expect(own).toMatchObject({ ok: true, value: { shell: true, items: [tile] } });
  });

  it("a clean file tile returns to main and the window closes", async () => {
    await browser.switchToWindow(label);
    await closeWindowAndWait();
    expect(await browser.getWindowHandles()).toContain(MAIN);
    expect(await browser.getWindowHandles()).not.toContain(label);
    expect(await listed()).not.toContain(label);
  });

  it.skip(`a dirty file tile keeps the window open (skipped: ${SKIPPED})`, () => {});
});
