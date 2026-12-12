// SPDX-License-Identifier: MIT
/**
 * ⌘J and ⇧⌘I with the tiles flag. On, ⌘J toggles the right bar on its last pin and ⇧⌘I opens the
 * Inbox wherever it is (a pin, a tile or the title bar); off, ⌘J toggles the right pane and ⇧⌘I
 * opens the right pane's Inbox, as today. The ids, keys and the action count are unchanged, so a
 * saved override on either id is kept, or listed under Conflicts when it collides.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: false, reads: 0 }));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: async () => {
    flag.reads += 1;
    return flag.on;
  },
}));
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  getActiveWorkspaceContext: () => ({ teamKey: "acme:delivery", workspace: null }),
}));
const spies = vi.hoisted(() => ({
  toggleRightPane: vi.fn(),
  revealSlot: vi.fn(),
  openLastPinOverlay: vi.fn(),
  openInboxWherever: vi.fn(),
}));
vi.mock("@/features/viewer/lib/focus-cascade", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/focus-cascade")>()),
  toggleRightPaneWithFocus: spies.toggleRightPane,
}));
vi.mock("@/features/shell/slots/reveal-slot", async (original) => ({
  ...(await original<typeof import("@/features/shell/slots/reveal-slot")>()),
  revealSlot: spies.revealSlot,
}));
vi.mock("@/features/shell/lib/pinned-edge-store", async (original) => ({
  ...(await original<typeof import("@/features/shell/lib/pinned-edge-store")>()),
  openLastPinOverlay: spies.openLastPinOverlay,
  openInboxWherever: spies.openInboxWherever,
}));

import { SHORTCUT_ACTIONS } from "./registry";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import {
  findBindingCollisions,
  getEffectiveShortcut,
  useShortcutsStore,
} from "@/shared/stores/shortcuts-store";

// Loading the registry reads no flag: the app's backend may not answer yet.
const readsAtImport = flag.reads;

const RIGHT_PANE = "viewer.toggle-right-pane";
const INBOX = "viewer.toggle-inbox-rollup";

const action = (id: string) => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`${id} not registered`);
  return found;
};
/** Runs an action and lets its flag read settle. */
async function press(id: string) {
  action(id).run();
  await vi.waitFor(() =>
    expect(Object.values(spies).some((spy) => spy.mock.calls.length > 0)).toBe(true),
  );
}

beforeEach(() => {
  resetTileKeysForTests();
  for (const spy of Object.values(spies)) spy.mockClear();
  useShortcutsStore.setState({ shortcuts: {} });
});

describe("with the tiles flag on", () => {
  beforeEach(() => {
    flag.on = true;
  });

  it("⌘J toggles the right bar on its last pin", async () => {
    await press(RIGHT_PANE);
    expect(spies.openLastPinOverlay).toHaveBeenCalledTimes(1);
    expect(spies.toggleRightPane).not.toHaveBeenCalled();
  });

  it("names ⌘J for the right bar in the menu and the shortcuts list", async () => {
    await readTileKeysFlag();
    expect(action(RIGHT_PANE).label).toBe("Toggle Right Bar");
    expect(action(RIGHT_PANE).menuPath).toEqual(["View", "Toggle Right Bar"]);
  });

  it("⇧⌘I opens the Inbox wherever it is", async () => {
    await press(INBOX);
    expect(spies.openInboxWherever).toHaveBeenCalledWith("acme:delivery");
    expect(spies.revealSlot).not.toHaveBeenCalled();
  });

  it("puts ⇧⌘I in View → Chat: tiles have no Panels submenu", async () => {
    await readTileKeysFlag();
    expect(action(INBOX).menuPath).toEqual(["View", "Chat"]);
  });
});

describe("with the tiles flag off", () => {
  beforeEach(() => {
    flag.on = false;
  });

  it("⌘J toggles the right pane, as today", async () => {
    await press(RIGHT_PANE);
    expect(spies.toggleRightPane).toHaveBeenCalledWith("acme:delivery");
    expect(spies.openLastPinOverlay).not.toHaveBeenCalled();
  });

  it("⇧⌘I opens the right pane's Inbox, as today", async () => {
    await press(INBOX);
    expect(spies.revealSlot).toHaveBeenCalledWith("right-pane", { surface: "inbox" });
    expect(spies.openInboxWherever).not.toHaveBeenCalled();
  });

  it("keeps the right pane's name in the menu", () => {
    expect(action(RIGHT_PANE).label).toBe("Toggle Right Pane");
    expect(action(RIGHT_PANE).menuPath).toEqual(["View", "Toggle Right Pane"]);
  });

  it("keeps ⇧⌘I under View → Panels", async () => {
    await readTileKeysFlag();
    expect(action(INBOX).menuPath).toEqual(["View", "Panels → Inbox"]);
  });
});

describe("the keys themselves", () => {
  it("ask for no flag while the registry loads", () => {
    expect(readsAtImport).toBe(0);
  });

  it("keep their ids and default keys", () => {
    expect(action(RIGHT_PANE).defaultKeystroke).toBe("CmdOrCtrl+J");
    expect(action(INBOX).defaultKeystroke).toBe("CmdOrCtrl+Shift+I");
  });

  it("keep a saved override on the old action", () => {
    useShortcutsStore.setState({ shortcuts: { [RIGHT_PANE]: "CmdOrCtrl+Alt+J" } });
    expect(getEffectiveShortcut(RIGHT_PANE)).toBe("CmdOrCtrl+Alt+J");
  });

  it("list a saved override that collides under Conflicts", () => {
    const shortcuts = { [RIGHT_PANE]: "CmdOrCtrl+Shift+I" };
    const collisions = findBindingCollisions(shortcuts);
    expect(collisions.flatMap((c) => c.actionIds)).toEqual(
      expect.arrayContaining([RIGHT_PANE, INBOX]),
    );
  });
});
