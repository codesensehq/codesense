// SPDX-License-Identifier: MIT
/**
 * A terminal tile's move ends nothing: every command the source's hand-off invokes is recorded
 * at the transport, and only `terminal_detach_view` reaches the session. The mutation row lets
 * go through a tab close, to show the check goes red.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ invoked: [] as string[] }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: vi.fn(async (command: string) => {
    io.invoked.push(command);
    return undefined;
  }),
}));
vi.mock("@/features/dashboard/lib/frame-lifecycle", () => ({
  flushFramesWhere: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/terminal/terminal-manager", () => ({
  terminalManager: { attaching: () => false },
}));

import type { TileHostHandle } from "@/shared/tiling/tile-host";
import { terminalCloseTab } from "@/tauri/commands";

import { createHandOff, type HandOffSide } from "./hand-off";
import { tileHandOffSide } from "./hand-off-tile";
import { resetTileOwnersForTests, useTileHostRef } from "./tile-body-owner";

const SHELL = "tab-7";

/** The commands that end a session or drop what it showed. */
const ENDING = ["terminal_close_tab", "terminal_close_workspace", "kill_session"];

function mountShell() {
  const handle: TileHostHandle = {
    subscribeTileRect: () => () => {},
    getTileRect: () => null,
    isBodyVisible: () => false,
    framesOf: () => [],
    hasBody: (k) => k === SHELL,
  };
  const { result, unmount } = renderHook(() => useTileHostRef());
  result.current(handle);
  return () => (result.current(null), unmount());
}

/** Moves the shell tile out through `side`, its ack committing, and gives the transport's
 *  record. */
async function moveOut(side: HandOffSide<unknown>): Promise<string[]> {
  const notTabs: HandOffSide<void> = { letGo: () => "gone", takeBack: () => {} };
  const source = createHandOff(notTabs, async () => "committed", side);
  io.invoked.length = 0;
  await source.onHandOff({
    key: { kind: "tile", team: "acme:docs", id: SHELL },
    moveId: "m1",
    budgetMs: 300,
    origin: "bring",
  });
  // The committed hook's command is not awaited.
  await Promise.resolve();
  return [...io.invoked];
}

let unmount: (() => void) | null = null;
beforeEach(() => {
  unmount = mountShell();
});
afterEach(() => {
  unmount?.();
  resetTileOwnersForTests();
});

describe("a terminal tile's move at the transport", () => {
  it("invokes terminal_detach_view and nothing that ends the session", async () => {
    const invoked = await moveOut(tileHandOffSide());

    expect(invoked).toContain("terminal_detach_view");
    expect(invoked.filter((c) => ENDING.includes(c))).toEqual([]);
  });

  it("mutation: a let-go that closes the tab is seen ending it", async () => {
    const side = tileHandOffSide();
    const closing: HandOffSide<unknown> = {
      ...side,
      letGo(key, recorded) {
        void terminalCloseTab(key.id, "kill");
        return side.letGo(key, recorded);
      },
    };

    const invoked = await moveOut(closing);

    expect(invoked.filter((c) => ENDING.includes(c))).toEqual(["terminal_close_tab"]);
  });
});
