// SPDX-License-Identifier: MIT
// The command ACL in a real satellite: a main-only command is refused there and accepted in
// `main`, and a dashboard rendered in a satellite reads a team file through its bridge and
// hears it change. The dashboard (`fixtures/probe.html`) posts what it got to the satellite's
// top page, so nothing here enters its cross-origin frame.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { browser, expect } from "@wdio/globals";
import {
  freshId,
  invoke,
  MAIN,
  open,
  principal,
  probeResults,
  seed,
  waitForProbeRead,
} from "./lib/driver";

describe("a satellite under the command ACL", () => {
  let probeHtml: string;
  let expectedPrincipal: string;

  before(async () => {
    ({ probeHtml } = await seed());
    expectedPrincipal = await principal();
  });

  it("refuses a main-only command in a bare satellite and accepts it in main", async () => {
    const args = { state: "{}", patch: true, expectedPrincipal };
    await open({ id: freshId("acl") });
    expect(await invoke("save_app_state", args)).toEqual({
      ok: false,
      refusal: "not allowed in this window: save_app_state",
    });
    await browser.closeWindow();

    // The empty patch writes no key. The file itself is not compared before and after: `main`
    // rewrites its live UI keys in the background, so two reads can differ by a timestamp.
    await browser.switchToWindow(MAIN);
    expect(await invoke("save_app_state", args)).toEqual({ ok: true, value: null });
  });

  // `open` takes up to 50 s, the probe stages 70 s and the rewrite wait 30 s.
  it("reads a team file through a satellite dashboard's bridge, then hears it change", async function () {
    this.timeout(180_000);
    const readFile = path.join(path.dirname(probeHtml), "probe-read.txt");
    const label = await open({ id: freshId("probe"), probe: probeHtml });

    // Wait on the frame's own handshake, not the paint or the registry's `pending`: both pass
    // before the frame's document runs. A stall names its stage.
    await waitForProbeRead();
    // The registry entry is ready by now, since the frame's document ran. Asserted, not waited on.
    const own = await invoke("window_get_slice", { label });
    expect(own).toEqual({ ok: true, value: expect.objectContaining({ pending: false }) });
    expect((await probeResults()).read).toBe(readFileSync(readFile, "utf8"));

    // A rewrite from outside the app reaches the dashboard as a files push, and its re-read
    // sees the new text.
    const changed = `rewritten by the driver ${Date.now()}\n`;
    writeFileSync(readFile, changed);
    await browser.waitUntil(async () => (await probeResults()).read === changed, {
      timeout: 30_000,
      timeoutMsg: "the probe dashboard never heard the rewrite",
    });
    expect((await probeResults()).push).toContain("probe-read.txt");
    await browser.closeWindow();
  });
});
