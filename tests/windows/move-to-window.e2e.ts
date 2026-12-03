// SPDX-License-Identifier: MIT
/**
 * The windows a tile's Move to ▸ offers: `window_move_targets` lists the other ready windows of
 * the repo that show a layout, by their numbers, and leaves out the caller and a window that
 * shows nothing.
 *
 * The move row is skipped: a move writes two group files that a tile host in each window has
 * mounted, which this build's driver cannot seed. The Rust rows (`groups::move_tile`) and the
 * Vitest rows (`cross-window-move.test.ts`) hold it meanwhile.
 */
import { browser, expect } from "@wdio/globals";

import { closeWindowAndWait, freshId, invoke, MAIN, open, seed } from "./lib/driver";
import { call } from "./lib/terminal";

const SKIPPED = "the driver cannot mount a tile host in a satellite in this build";

interface Target {
  label: string;
  number: number;
  shows: string;
  repo: string;
}

describe("the windows Move to offers", () => {
  const labels: string[] = [];
  let repo = "";
  let shows = "";

  before(async () => {
    await seed();
    const shown = await open({ id: freshId("shows") });
    const empty = await open({ id: freshId("empty") });
    labels.push(shown, empty);
    await browser.switchToWindow(MAIN);
    const own = await invoke("window_get_slice", { label: MAIN });
    const found = (own as { ok: boolean; value?: { repo: string | null } }).value?.repo;
    if (!found) throw new Error(`main has no repo: ${JSON.stringify(own)}`);
    repo = found;
    shows = `${repo}:${freshId("group")}`;
    await call("window_set_repo", { label: shown, repo });
    await call("window_set_layout", { label: shown, layoutRef: shows });
    await call("window_set_repo", { label: empty, repo });
  });

  after(async () => {
    for (const label of labels) {
      if ((await browser.getWindowHandles()).includes(label)) {
        await browser.switchToWindow(label);
        await closeWindowAndWait();
      }
    }
    await browser.switchToWindow(MAIN);
  });

  it("lists the window that shows a layout, not the caller or a window showing nothing", async () => {
    await browser.switchToWindow(MAIN);
    const rows = (await call("window_move_targets", { repo })) as Target[];
    expect(rows.map((row) => row.label)).toEqual([labels[0]]);
    expect(rows[0]).toMatchObject({ repo, shows });
    expect(rows[0]!.number).toBeGreaterThan(1);
  });

  it("does not list the window it is asked from", async () => {
    await browser.switchToWindow(labels[0]!);
    const rows = (await call("window_move_targets", { repo })) as Target[];
    expect(rows.map((row) => row.label)).not.toContain(labels[0]);
  });

  it.skip(`moves a tile to the listed window (skipped: ${SKIPPED})`, () => {});
});
