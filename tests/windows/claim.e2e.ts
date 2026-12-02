// SPDX-License-Identifier: MIT
/**
 * Tile bodies follow the window that shows them, across two real webviews. A satellite holds a
 * tile's body; `main` shows the tile and claims it, and the body moves to `main`, with no focus.
 *
 * Two rows are skipped: a body the owner shows stays put, and a dirty file does not move. Both
 * need a tile host mounted in the satellite, which this build's driver cannot seed. The Rust and
 * Vitest rows hold both meanwhile (`windows::claims`, `hand-off.tile.test.ts`).
 */
import { browser, expect } from "@wdio/globals";

import { closeWindowAndWait, freshId, invoke, MAIN, open, seed } from "./lib/driver";
import { call } from "./lib/terminal";

const SKIPPED = "the driver cannot mount a tile host in a satellite in this build";

describe("a tile claimed by the window that shows it", () => {
  const tile = {
    kind: "tile",
    team: "root:windows-e2e",
    id: `doc:root:windows-e2e/${freshId("claim")}.md`,
  };
  let label = "";

  before(async () => {
    await seed();
    label = await open({ id: freshId("claim") });
    await browser.switchToWindow(MAIN);
    await call("window_move_item", { key: tile, target: label });
  });

  after(async () => {
    if (label && (await browser.getWindowHandles()).includes(label)) {
      await browser.switchToWindow(label);
      await closeWindowAndWait();
    }
  });

  it("moves to main, which claims it, and focuses nothing", async () => {
    await browser.switchToWindow(MAIN);
    expect(await invoke("window_claim_item", { key: tile })).toEqual({
      ok: true,
      value: { status: "committed" },
    });
    const own = await invoke("window_get_slice", { label });
    expect(own).toMatchObject({ ok: true, value: { items: [] } });
    expect(await browser.getWindowHandle()).toBe(MAIN);
  });

  it.skip(`stays put while the owner shows it (skipped: ${SKIPPED})`, () => {});

  it.skip(`a dirty file does not move (skipped: ${SKIPPED})`, () => {});
});
