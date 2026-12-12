// SPDX-License-Identifier: MIT
/**
 * The shared move commands (`move-commands.ts`): the one `tiles` flag check, the two moves
 * through `window_move_item`, the abort toast, and a refusal shown on the entry, in the
 * palette and as the toast, with no `window_move_item` call after it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tiles: true,
  main: true,
  aborted: null as ((event: { payload: unknown }) => void) | null,
  listen: vi.fn(),
}));

vi.mock("@/tauri/commands", () => ({
  getTilesEnabled: vi.fn(async () => h.tiles),
  windowMoveItem: vi.fn(),
  windowCanMoveBodies: vi.fn(),
  windowFocusOwner: vi.fn(),
  windowOpenInMain: vi.fn(async () => undefined),
  windowTeamContentRoot: vi.fn(async (team: string) => {
    if (team !== "acme:docs") throw new Error("unknown_team");
    return "/home/me/work/acme/docs/content";
  }),
}));
vi.mock("@/shared/lib/current-window", () => ({
  isMainWindow: () => h.main,
  currentWebviewWindow: () => ({ listen: h.listen }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { toast } from "sonner";
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import {
  windowCanMoveBodies,
  windowFocusOwner,
  windowMoveItem,
  windowOpenInMain,
  windowTeamContentRoot,
} from "@/tauri/commands";

import type { ItemKey } from "./item-key";
import {
  MOVE_INTO_MAIN_WINDOW,
  MOVE_TO_NEW_WINDOW,
  moveEntries,
  moveItemTo,
  moveItemToMain,
  moveItemToNewWindow,
  moveRefusal,
  openInMain,
  resetMoveCommandsForTests,
  type CanMoveResult,
} from "./move-commands";
import { NOT_REHYDRATABLE_TEXT } from "./rehydratable";
import { markRefusalShown } from "./shown-refusals";
import { MOVE_ABORTED_EVENT } from "./window-slice";

const tab: ItemKey = { kind: "tab", team: "acme", id: "docs/mockups.html" };

/** A tab's refusal and abort texts (each starts "Couldn’t move ‹name›"), and the default. */
const TAB_REASONS = [
  ["no_ack", "Couldn’t move mockups.html: the other window didn’t answer"],
  ["timeout", "Couldn’t move mockups.html: the other window didn’t answer"],
  ["dirty", "Couldn’t move mockups.html: it has an unsaved edit; finish or discard it first"],
  ["moving", "Couldn’t move mockups.html: it is already moving"],
  ["not_rehydratable", "Couldn’t move mockups.html: this tab can’t be reopened in another window"],
  ["window_failed", "Couldn’t move mockups.html: the new window didn’t open"],
  ["persist_failed", "Couldn’t move mockups.html: the move couldn’t be saved"],
  ["stale", "Couldn’t move mockups.html: it changed; try again"],
  ["gone", "Couldn’t move mockups.html: it was closed"],
  ["pending_target", "Couldn’t move mockups.html"],
  ["self", "Couldn’t move mockups.html"],
  ["unknown_target", "Couldn’t move mockups.html"],
  ["tiles_off", "Couldn’t move mockups.html"],
  ["quit", "Couldn’t move mockups.html"],
] as const;
const moveItem = vi.mocked(windowMoveItem);
const canMoveCheck = vi.mocked(windowCanMoveBodies);
const toastError = vi.mocked(toast.error);

const OTHER_MACHINE =
  "Terminals on other Machines can’t move to another window yet. devbox has terminals here.";
const OLD_SERVER = "Update the terminal server to move terminals between windows";

/** A `window_can_move_bodies` answer for each of `keys`, refusing the ones in `refused`. */
function canMove(keys: ItemKey[], refused: Map<ItemKey, CanMoveResult>): CanMoveResult[] {
  return keys.map((key) => refused.get(key) ?? { key, ok: true });
}

beforeEach(() => {
  h.tiles = true;
  h.main = true;
  h.aborted = null;
  h.listen.mockImplementation(async (event: string, handler: typeof h.aborted) => {
    if (event === MOVE_ABORTED_EVENT) h.aborted = handler;
    return () => {};
  });
  moveItem.mockResolvedValue({ status: "started", moveId: "m1", target: "pane-1" });
  canMoveCheck.mockImplementation(async (keys) => keys.map((key) => ({ key, ok: true })));
  resetTilesEnabledForTests();
  resetMoveCommandsForTests();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the tiles flag", () => {
  it("with the flag off, offers no new-window entry and a direct call makes no move", async () => {
    h.tiles = false;
    expect(await moveEntries(tab)).toEqual([]);
    expect(await moveItemToNewWindow(tab)).toBeNull();
    expect(moveItem).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("with the flag on, offers Move to New Window in main", async () => {
    const entries = await moveEntries(tab);
    expect(entries.map((e) => e.label)).toEqual([MOVE_TO_NEW_WINDOW]);
    expect(entries[0].disabledReason).toBeUndefined();
  });

  it("in a satellite, offers Move into Main Window beside it", async () => {
    h.main = false;
    const entries = await moveEntries(tab);
    expect(entries.map((e) => e.label)).toEqual([MOVE_TO_NEW_WINDOW, MOVE_INTO_MAIN_WINDOW]);
  });

  it("reads the flag once", async () => {
    await moveEntries(tab);
    await moveItemToNewWindow(tab);
    const { getTilesEnabled } = await import("@/tauri/commands");
    expect(vi.mocked(getTilesEnabled)).toHaveBeenCalledTimes(1);
  });
});

describe("the moves", () => {
  it("moveItemToNewWindow calls window_move_item with to new and no from", async () => {
    expect(await moveItemToNewWindow(tab)).toEqual({
      status: "started",
      moveId: "m1",
      target: "pane-1",
    });
    expect(moveItem).toHaveBeenCalledExactlyOnceWith(tab, "new");
  });

  it("moveItemToMain calls window_move_item with to main", async () => {
    h.main = false;
    await moveItemToMain(tab);
    expect(moveItem).toHaveBeenCalledExactlyOnceWith(tab, "main");
  });

  it("an entry runs its move", async () => {
    h.main = false;
    const [toNew, toMain] = await moveEntries(tab);
    await toNew.run();
    await toMain.run();
    expect(moveItem.mock.calls).toEqual([
      [tab, "new"],
      [tab, "main"],
    ]);
  });

  it("listens for aborts before the move starts", async () => {
    let listening = false;
    h.listen.mockImplementation(async (_event: string, handler: typeof h.aborted) => {
      h.aborted = handler;
      listening = true;
      return () => {};
    });
    moveItem.mockImplementation(async () => {
      expect(listening).toBe(true);
      return { status: "started", moveId: "m1", target: "pane-1" };
    });
    await moveItemToNewWindow(tab);
    await moveItemToNewWindow(tab);
    expect(h.listen).toHaveBeenCalledOnce();
  });

  it("a commit leaves raising and focusing the target to the registry", async () => {
    // The registry focuses the target once the move commits (`moves.rs`); a second focus
    // from here could take focus back from a window the person moved to since.
    expect(await moveItemToNewWindow(tab)).toMatchObject({ target: "pane-1" });
    expect(windowFocusOwner).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("aborts", () => {
  it("a tab that turned dirty during the hand-off shows closeTab's toast alone", async () => {
    await moveItemToNewWindow(tab);
    markRefusalShown(tab);
    h.aborted?.({ payload: { key: tab, moveId: "m1", reason: "dirty" } });
    expect(toastError).not.toHaveBeenCalled();
    // The mark is spent: a later abort for the item shows its toast.
    h.aborted?.({ payload: { key: tab, moveId: "m2", reason: "dirty" } });
    expect(toastError).toHaveBeenCalledOnce();
  });

  it.each(TAB_REASONS)("an abort for %s shows its reason", async (reason, text) => {
    await moveItemToNewWindow(tab);
    h.aborted?.({ payload: { key: tab, moveId: "m1", reason } });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(text);
  });

  it.each([
    ["dirty", "shell-1 has an unsaved edit; finish or discard it first"],
    ["timeout", "Couldn’t move shell-1: the new window didn’t open"],
    ["gone", "Couldn’t move shell-1: the other window closed"],
    ["persist_failed", "Couldn’t move shell-1: windows couldn’t be saved"],
  ])("a tile's abort for %s keeps its own text", async (reason, text) => {
    const tile: ItemKey = { kind: "tile", team: "acme", id: "shell-1" };
    await moveItemToNewWindow(tile);
    h.aborted?.({ payload: { key: tile, moveId: "m1", reason } });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(text);
  });

  it("an open in a new window's abort shows nothing: its answer does", async () => {
    await moveItemToNewWindow(tab);
    const layout: ItemKey = { kind: "layout", team: "acme", id: "fg-morning" };
    for (const reason of ["dirty", "timeout", "no_ack", "gone"]) {
      h.aborted?.({ payload: { key: layout, moveId: "m1", reason } });
    }
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a tab's reasons", () => {
  it.each(TAB_REASONS)("a refusal for %s shows its reason", async (reason, text) => {
    moveItem.mockResolvedValue({ status: "refused", reason });
    expect(await moveItemToNewWindow(tab)).toEqual({ status: "refused", reason });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(text);
  });

  it("a tab that can't be reopened elsewhere has its entry dimmed and asks nothing", async () => {
    const settings: ItemKey = { kind: "tab", team: "acme:mail", id: "virtual://settings" };
    const [entry] = await moveEntries(settings);
    expect(entry.disabledReason).toBe("This tab can’t be reopened in another window");
    await entry.run();
    expect(moveItem).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "This tab can’t be reopened in another window",
    );
  });

  it("an inbox message tab is offered", async () => {
    const inbox: ItemKey = { kind: "tab", team: "acme:mail", id: "virtual://inbox-message/7" };
    const [entry] = await moveEntries(inbox);
    expect(entry.disabledReason).toBeUndefined();
  });
});

describe("refusals", () => {
  const shell: ItemKey = { kind: "tile", team: "acme", id: "shell-1" };
  const agent: ItemKey = { kind: "tile", team: "acme", id: "agent-1" };
  const group: ItemKey = { kind: "group", team: "acme", id: "release-prep" };

  it("a refused tile's entry is disabled with the reason", async () => {
    const check = canMove(
      [shell],
      new Map([[shell, { key: shell, ok: false, reason: "old_server", text: OLD_SERVER }]]),
    );
    const [entry] = await moveEntries(shell, { check });
    expect(entry.disabledReason).toBe(OLD_SERVER);
  });

  it("a group is refused when one of its tiles is, with that tile's text", async () => {
    const check = canMove(
      [shell, agent],
      new Map([[agent, { key: agent, ok: false, reason: "other_machine", text: OTHER_MACHINE }]]),
    );
    const [entry] = await moveEntries(group, { check });
    expect(entry.disabledReason).toBe(OTHER_MACHINE);
  });

  it("a group whose tiles all pass is offered", async () => {
    const [entry] = await moveEntries(group, { check: canMove([shell, agent], new Map()) });
    expect(entry.disabledReason).toBeUndefined();
  });

  it("a refusal for a move reason shows that reason's text", async () => {
    const check = [{ key: shell, ok: false, reason: "moving" }];
    const [entry] = await moveEntries(shell, { check });
    expect(entry.disabledReason).toBe("shell-1 is already moving");
  });

  it("a refused entry run from the palette shows the toast and makes no move", async () => {
    const check = [{ key: shell, ok: false, reason: "other_machine", text: OTHER_MACHINE }];
    const [entry] = await moveEntries(shell, { check });
    await entry.run();
    expect(toastError).toHaveBeenCalledExactlyOnceWith(OTHER_MACHINE);
    expect(moveItem).not.toHaveBeenCalled();
  });

  it("a direct call with a refused check makes no move", async () => {
    const check = [{ key: shell, ok: false, reason: "old_server", text: OLD_SERVER }];
    expect(await moveItemToNewWindow(shell, { check })).toBeNull();
    expect(moveItem).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith(OLD_SERVER);
  });

  it("a move runs the up-front can-move check with the key, the target and its tab", async () => {
    const tile: ItemKey = { kind: "tile", team: "acme:docs", id: "shell-1" };
    await moveItemTo(tile, "pane-3");
    expect(canMoveCheck).toHaveBeenCalledExactlyOnceWith([tile], "pane-3", [null]);
    expect(moveItem).toHaveBeenCalledExactlyOnceWith(tile, "pane-3");
  });

  it("an up-front refusal shows the move's toast text and never calls window_move_item", async () => {
    canMoveCheck.mockResolvedValue([{ key: shell, ok: false, reason: "moving" }]);
    expect(await moveItemToNewWindow(shell)).toBeNull();
    expect(moveItem).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("shell-1 is already moving");
  });

  it("an up-front check that fails leaves the move to its own checks", async () => {
    canMoveCheck.mockRejectedValue(new Error("ipc down"));
    await moveItemToNewWindow(shell);
    expect(moveItem).toHaveBeenCalledExactlyOnceWith(shell, "new");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a refusal at move time shows as the toast", async () => {
    moveItem.mockResolvedValue({ status: "refused", reason: "moving" });
    expect(await moveItemToNewWindow(shell)).toEqual({ status: "refused", reason: "moving" });
    expect(toastError).toHaveBeenCalledExactlyOnceWith("shell-1 is already moving");
  });

  it("a new window that fails to open refuses the start with the toast", async () => {
    // The registry builds the window before the move starts; a failed build refuses it, and
    // no abort follows (`moves.rs`).
    moveItem.mockResolvedValue({ status: "refused", reason: "window_failed" });
    expect(await moveItemToNewWindow(shell)).toEqual({
      status: "refused",
      reason: "window_failed",
    });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn’t move shell-1: the new window didn’t open",
    );
  });

  it("a move into a satellite that holds an item already says so", async () => {
    moveItem.mockResolvedValue({ status: "refused", reason: "occupied" });
    await moveItemTo(tab, "pane-3");
    expect(moveItem).toHaveBeenCalledExactlyOnceWith(tab, "pane-3");
    expect(toastError).toHaveBeenCalledExactlyOnceWith("That window already has an item open");
  });

  it("a move to the window it is in already shows nothing", async () => {
    moveItem.mockResolvedValue({ status: "refused", reason: "self" });
    await moveItemToMain(shell);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a file of a context worktree is refused up front: a satellite loads no worktree roster", async () => {
    const file: ItemKey = { kind: "tab", team: "acme", id: "/work/wt-1/acme/docs/plan.md" };
    useWorktreeRosterStore.setState({
      rows: [{ kind: "context", id: "wt-1", path: "/work/wt-1", launchCwd: "/work/wt-1/acme" }],
    } as never);
    try {
      expect(moveRefusal(file)).toBe(NOT_REHYDRATABLE_TEXT);
      expect(await moveItemToNewWindow(file)).toBeNull();
      expect(moveItem).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_REHYDRATABLE_TEXT);
      expect(moveRefusal({ ...file, id: "/work/acme/docs/plan.md" })).toBeNull();
    } finally {
      useWorktreeRosterStore.setState({ rows: null });
    }
  });

  it("a failed call shows the generic toast", async () => {
    moveItem.mockRejectedValue(new Error("ipc down"));
    expect(await moveItemToNewWindow(tab)).toBeNull();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Couldn’t move mockups.html");
  });
});

describe("openInMain", () => {
  const ROOT = "/home/me/work/acme/docs/content";
  const openMain = vi.mocked(windowOpenInMain);

  it("sends the path relative to the team's content root, with the options", async () => {
    await openInMain({
      team: "acme:docs",
      path: `${ROOT}/plans/a.html`,
      openInNewTab: true,
      hash: "#plan",
    });
    expect(openMain).toHaveBeenCalledExactlyOnceWith({
      team: "acme:docs",
      path: "plans/a.html",
      openInNewTab: true,
      hash: "#plan",
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("asks for a team's root once", async () => {
    await openInMain({ team: "acme:docs", path: `${ROOT}/a.md` });
    await openInMain({ team: "acme:docs", path: `${ROOT}/b.md` });
    expect(windowTeamContentRoot).toHaveBeenCalledOnce();
  });

  it("a team this app doesn't know shows the toast and sends nothing", async () => {
    await openInMain({ team: "acme:gone", path: "/elsewhere/a.md" });
    expect(openMain).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn’t open a.md: its context repo isn’t available",
    );
  });

  it("a path outside the team's content root shows the toast and sends nothing", async () => {
    await openInMain({ team: "acme:docs", path: "/home/me/work/acme/other/content/a.md" });
    expect(openMain).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Couldn’t open a.md");
  });

  it("a refused open shows the toast", async () => {
    openMain.mockRejectedValueOnce("bad_path");
    await openInMain({ team: "acme:docs", path: `${ROOT}/a.md` });
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Couldn’t open a.md");
  });
});
