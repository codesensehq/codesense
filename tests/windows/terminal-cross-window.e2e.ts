// SPDX-License-Identifier: MIT
/**
 * A shell tile moved to a satellite is still one terminal: `main` counts the satellite's tile as
 * held, so it never puts the shell in its tray while the satellite shows it, and the session
 * stays the same live one. Once the satellite closes, `main` returns the shell to its tray, once.
 *
 * Both shells carry the tile tag and no tile in `main` holds either: only the satellite's tile
 * holds the moved one. The other is a control, returned to the tray, so a pass proves `main`'s
 * reconcile ran.
 *
 * Skipped: closing the tile in the satellite, and an agent's tile. Both need a tile host mounted
 * in the satellite, which this build's driver cannot seed. The Vitest rows hold them meanwhile
 * (`tile-terminal-close.test.ts`, `tile-terminals.held-elsewhere.test.ts`).
 */
import { browser, expect } from "@wdio/globals";

import { closeWindowAndWait, freshId, invoke, MAIN, open, seed } from "./lib/driver";
import { call, everywhere, openShell, seen, sessionRef } from "./lib/terminal";

const SKIPPED = "the driver cannot mount a tile host in a satellite in this build";
const TEAM = "root:windows-e2e";
// A host workspace key, `<team>|<form>` (`src/shared/lib/workspace-key.ts`): `main` reads its
// tiled terminals only from keys it can split into a team.
const KEY_SEPARATOR = "|";
// `TILE_TAG` and `USER_HIDDEN_TAG` (`src/shared/lib/terminal-layout-projection.ts`).
const TILE = "tile";
const HIDDEN = "hidden";

interface Entry {
  session: string;
  workspace: string;
  state: { kind: string };
  tags: Record<string, string>;
}

/** Every entry for `session`, in any workspace, as `main` sees it: a terminal whose home has no
 *  workspace record is placed in its team's active workspace once it is back in the tray. */
async function entries(session: string): Promise<Entry[]> {
  await browser.switchToWindow(MAIN);
  return (await everywhere(session)) as unknown as Entry[];
}

/** Waits until `session` is in `main`'s tray: tile tag gone, marked hidden. A timeout says what
 *  `main` showed, and whether its tile host is mounted (the reconcile runs without it). */
async function waitForTray(session: string, why: string): Promise<void> {
  try {
    await browser.waitUntil(
      async () => {
        const [entry] = await entries(session);
        return !!entry && entry.tags[HIDDEN] === "tab" && !(TILE in entry.tags);
      },
      { timeout: 30_000, interval: 250 },
    );
  } catch {
    const host = await browser.execute(
      () => document.querySelector("[data-tile-host-mount]") !== null,
    );
    throw new Error(
      `${why}: main shows ${JSON.stringify(await entries(session))}, tile host mounted: ${host}`,
    );
  }
}

describe("a shell tile in a satellite", () => {
  const id = freshId("ws");
  const workspace = `${TEAM}${KEY_SEPARATOR}${id}`;
  const moved = freshId("tab");
  const control = freshId("tab");
  const tile = { kind: "tile", team: TEAM, id: moved };
  let label = "";
  let refs: ReturnType<typeof sessionRef>[] = [];

  before(async () => {
    // The seeded team is main's active team, its terminal section shown, so main's tiles
    // start from a known state. main returns tiled terminals no tile holds either way.
    await seed({ activeTeam: true });
    await openShell(workspace, moved, process.env.HOME!);
    await openShell(workspace, control, process.env.HOME!);
    const { target } = await seen(workspace);
    refs = [sessionRef(target, moved), sessionRef(target, control)];
    label = await open({ id: freshId("cross") });
    await browser.switchToWindow(MAIN);
    await call("window_move_item", { key: tile, to: label });
    for (const session of refs)
      await call("terminal_set_tags", { session, patch: { [TILE]: id, [HIDDEN]: null } });
  });

  after(async () => {
    if (label && (await browser.getWindowHandles()).includes(label)) {
      await browser.switchToWindow(label);
      await closeWindowAndWait();
    }
    await browser.switchToWindow(MAIN);
    for (const session of refs) await invoke("terminal_close_tab", { session, mode: "kill" });
  });

  it("stays out of main's tray while the satellite holds it, as the same live session", async () => {
    await waitForTray(control, "main never returned the unheld control to its tray");
    const found = await entries(moved);
    expect(found).toHaveLength(1);
    expect(found[0]!.workspace).toBe(workspace);
    expect(found[0]!.state.kind).toBe("live");
    expect(found[0]!.tags[TILE]).toBe(id);
    expect(found[0]!.tags).not.toHaveProperty(HIDDEN);
  });

  it("returns to main's tray once when the satellite closes", async () => {
    await browser.switchToWindow(label);
    await closeWindowAndWait();
    await waitForTray(moved, "main never returned the shell after its window closed");
    const found = await entries(moved);
    expect(found).toHaveLength(1);
    expect(found[0]!.state.kind).toBe("live");
  });

  it.skip(`ends the shell when its tile closes in the satellite (skipped: ${SKIPPED})`, () => {});

  it.skip(`returns an agent's tile to the tray once (skipped: ${SKIPPED})`, () => {});
});
