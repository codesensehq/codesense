// SPDX-License-Identifier: MIT
/**
 * A shell tile's live body moves from a satellite to `main` with Bring here, and its terminal
 * never stops: a counting command keeps counting with no gap, under the same session id and with
 * no exit. Needs the `tiles` flag, a real PTY and a tile host in both windows.
 *
 * Skipped: this build refuses a terminal tile in a satellite, so the satellite cannot hold the
 * tile this row brings back. It runs once satellites host terminal tiles.
 */
import { browser, expect } from "@wdio/globals";

import { closeWindowAndWait, freshId, invoke, MAIN, open, seed } from "./lib/driver";
import { call, openShell, seen, sessionRef } from "./lib/terminal";

const SKIPPED = "a satellite does not host terminal tiles in this build";

/** The numbers the counter has printed, in order. */
async function counted(ptyId: unknown): Promise<number[]> {
  const { text } = (await call("read_terminal_text", { ptyId, lines: 400, mode: "normal" })) as {
    text: string;
  };
  return [...text.matchAll(/^n(\d+)$/gm)].map((m) => Number(m[1]));
}

describe("a shell tile brought to main", () => {
  const workspace = `root:windows-e2e/${freshId("ws")}`;
  const session = freshId("tab");
  const tile = { kind: "tile", team: "root:windows-e2e", id: session };
  let label = "";
  let ref: ReturnType<typeof sessionRef>;

  before(async function () {
    // Mocha's skip takes no reason: SKIPPED names it.
    this.skip();
    await seed();
    await openShell(workspace, session, process.env.HOME!);
    ref = sessionRef((await seen(workspace)).target, session);
    await call("write_pty", {
      sessionId: ref,
      data: "i=0; while :; do i=$((i+1)); echo n$i; sleep 0.1; done\r",
    });
    label = await open({ id: freshId("bring") });
    await browser.switchToWindow(MAIN);
    await call("window_move_item", { key: tile, target: label });
  });

  after(async () => {
    if (label && (await browser.getWindowHandles()).includes(label)) {
      await browser.switchToWindow(label);
      await closeWindowAndWait();
    }
    if (ref) await invoke("terminal_close_tab", { session: ref, mode: "kill" });
  });

  it(`keeps counting with no gap, same session, no exit (skipped: ${SKIPPED})`, async () => {
    const before = await counted(ref);
    await browser.switchToWindow(MAIN);
    expect(await call("window_bring_item", { key: tile })).toEqual({ status: "committed" });
    await browser.waitUntil(async () => (await counted(ref)).length > before.length + 5, {
      timeoutMsg: "the counter stopped after the move",
    });
    const after = await counted(ref);
    expect(after.slice(0, before.length)).toEqual(before);
    after.forEach((n, i) => expect(n).toBe(after[0]! + i));
    const { tabs } = await seen(workspace);
    expect(tabs.find((t: { session: string }) => t.session === session)).toMatchObject({
      state: "live",
    });
  });
});
