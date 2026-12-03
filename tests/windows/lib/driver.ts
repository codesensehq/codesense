// SPDX-License-Identifier: MIT
// What the two-window specs share: `main`'s driver door (`window.__CODESENSE_WINDOWS_E2E__`,
// `src/app/e2e-windows-control.ts`), switching between windows (the embedded WebDriver server's
// handles are the window labels), and a plain `invoke` in whichever window is current.
import { randomUUID } from "node:crypto";
import { browser } from "@wdio/globals";
import { probeReached } from "../../../src/app/e2e-probe-stage";

export const MAIN = "main";

/** What a spec asks the seed for beyond the probe org and team (`WindowsE2eSeedOptions` in
 *  `src/app/e2e-windows-control.ts`). `activeTeam`: make the seeded team `main`'s active team
 *  and show its terminal section; the seed resolves once the tile host mounts. The tiled
 *  terminal reconcile runs whenever tiles are on, the section shown or hidden; the door can only
 *  show the section, never hide it. Off by default. */
interface SeedOptions {
  activeTeam?: boolean;
}

/** What the seed made: the probe dashboard's path, and the org and team holding it. */
interface Seeded {
  probeHtml: string;
  orgSlug: string;
  team: string;
}

interface Door {
  seed(options?: SeedOptions): Promise<Seeded>;
  open(options: { id: string; probe?: string }): Promise<string>;
}

type DriverWindow = Window & {
  __CODESENSE_WINDOWS_E2E__?: Door;
  __CODESENSE_PROBE_RESULTS__?: Record<string, string>;
  __CODESENSE_CONFIGURATION_E2E__?: { snapshot(): { principal: string | null } };
  __TAURI_INTERNALS__?: { invoke(cmd: string, args?: unknown): Promise<unknown> };
};

/** An id no other spec in this launch uses: a window's entry outlives its close. */
export function freshId(name: string): string {
  return `${name}-${randomUUID().slice(0, 8)}`;
}

/** Waits for `main`'s door, then seeds once (a second seed returns the same path). */
export async function seed(options: SeedOptions = {}): Promise<Seeded> {
  await browser.switchToWindow(MAIN);
  await browser.waitUntil(
    () => browser.execute(() => Boolean((window as DriverWindow).__CODESENSE_WINDOWS_E2E__)),
    { timeout: 60_000, timeoutMsg: "main never registered the windows e2e door" },
  );
  return browser.execute(
    (o) => (window as DriverWindow).__CODESENSE_WINDOWS_E2E__!.seed(o),
    options,
  );
}

/** Opens `pane-<id>` from `main` and switches to it once its root has rendered. */
export async function open(options: { id: string; probe?: string }): Promise<string> {
  await browser.switchToWindow(MAIN);
  const label = await browser.execute(
    (o) => (window as DriverWindow).__CODESENSE_WINDOWS_E2E__!.open(o),
    options,
  );
  await browser.waitUntil(async () => (await browser.getWindowHandles()).includes(label), {
    timeoutMsg: `${label} never got a window handle`,
  });
  await browser.switchToWindow(label);
  await browser.waitUntil(
    () => browser.execute(() => document.querySelector("[data-satellite-root]") !== null),
    { timeout: 30_000, timeoutMsg: `${label} never rendered its satellite root` },
  );
  return label;
}

/**
 * Closes the current window, waits until its handle is gone, then switches to `main`. Switching
 * before the handle is gone sends `switchToWindow` to the closed label, and the next window's
 * script then times out.
 */
export async function closeWindowAndWait(): Promise<void> {
  const label = await browser.getWindowHandle();
  await browser.closeWindow();
  await browser.waitUntil(async () => !(await browser.getWindowHandles()).includes(label), {
    timeout: 10_000,
    timeoutMsg: `${label} still has a window handle 10 s after its close`,
  });
  await browser.switchToWindow(MAIN);
}

// Never `error`: a script result with an `error` field reads to the WebDriver client as a
// W3C error response, which it throws with that field's text.
export type Invoked = { ok: true; value: unknown } | { ok: false; refusal: string };

/** `invoke(cmd, args)` in the current window; a refusal is returned, not thrown. */
export async function invoke(cmd: string, args?: Record<string, unknown>): Promise<Invoked> {
  return await browser.execute(
    (c, a) =>
      (window as DriverWindow).__TAURI_INTERNALS__!.invoke(c, a).then(
        (value): Invoked => ({ ok: true, value }),
        (e: unknown): Invoked => ({ ok: false, refusal: String(e) }),
      ),
    cmd,
    args ?? {},
  );
}

/** `main`'s active profile principal, as its configuration door reports it. */
export async function principal(): Promise<string> {
  await browser.switchToWindow(MAIN);
  const found = await browser.execute(
    () => (window as DriverWindow).__CODESENSE_CONFIGURATION_E2E__?.snapshot().principal ?? null,
  );
  if (!found) throw new Error("main has no active profile principal");
  return found;
}

/** The current window's probe results, `{}` until its dashboard posts one. */
export async function probeResults(): Promise<Record<string, string>> {
  return await browser.execute(() => ({ ...(window as DriverWindow).__CODESENSE_PROBE_RESULTS__ }));
}

/**
 * How long each handshake stage may take, in ms. They total 70 s. A spec that waits on them also
 * spends up to 50 s in `open` and 30 s on the rewrite wait, so it sets its own mocha timeout.
 */
const PROBE_STAGE_TIMEOUTS = {
  frame: 30_000,
  ready: 15_000,
  visibility: 10_000,
  read: 15_000,
} as const;

/**
 * Waits for the probe's handshake in stages: `frame`, `ready`, `visibility` heard `true`, then
 * `read`. The stage that times out throws `probe stalled at <stage>: <results JSON>`, so a red
 * run names where the bridge stopped. Any other error is rethrown as it is.
 */
export async function waitForProbeRead(): Promise<Record<string, string>> {
  for (const [stage, timeout] of Object.entries(PROBE_STAGE_TIMEOUTS) as [
    keyof typeof PROBE_STAGE_TIMEOUTS,
    number,
  ][]) {
    try {
      await browser.waitUntil(async () => probeReached(stage, await probeResults()), { timeout });
    } catch (cause) {
      if (!(cause instanceof Error) || !/^waitUntil condition timed out/.test(cause.message))
        throw cause;
      // A failed read here must not replace the stall error.
      const results = await probeResults().catch(() => ({ unread: "results unavailable" }));
      throw new Error(`probe stalled at ${stage}: ${JSON.stringify(results)}`, { cause });
    }
  }
  return probeResults();
}
