// SPDX-License-Identifier: MIT
/** One native menu click runs once: the listener registers on this window's webview handle,
 *  `main` runs the action, and a satellite runs a `focused` action's runner itself and shows
 *  `main`, then forwards the rest to it, once. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  label: "main",
  handlers: [] as ((event: { payload: string }) => void)[],
  unlistened: 0,
}));

const mocks = vi.hoisted(() => {
  const order: string[] = [];
  return {
    order,
    handleListen: vi.fn(),
    emitTo: vi.fn(async (_target: string, _event: string, id: string) => {
      order.push(`emitTo ${id}`);
    }),
    windowShowMain: vi.fn(async () => {
      order.push("window_show_main");
    }),
    windowList: vi.fn(async () => [{ label: "main" }, { label: "pane-1" }]),
    windowFocus: vi.fn(async () => {}),
    dispatchMenuAction: vi.fn(),
    runDone: vi.fn(() => "done" as const),
    runForward: vi.fn(() => "forward" as const),
  };
});

vi.mock("@/tauri/commands", () => ({
  windowShowMain: mocks.windowShowMain,
  windowList: mocks.windowList,
  windowFocus: mocks.windowFocus,
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: mocks.emitTo,
  listen: () => {
    throw new Error("the menu listener must not register through the global listen");
  },
}));

vi.mock("@/shared/lib/current-window", () => ({
  MAIN_WINDOW_LABEL: "main",
  currentWindowLabel: () => state.label,
  isMainWindow: () => state.label === "main",
  currentWebviewWindow: () => ({
    listen: async (event: string, handler: (event: { payload: string }) => void) => {
      mocks.handleListen(event);
      state.handlers.push(handler);
      return () => {
        state.unlistened += 1;
      };
    },
  }),
}));

vi.mock("@/app/menu-action-dispatch", async (importActual) => ({
  isTwinOfLastRun: (await importActual<typeof import("@/app/menu-action-dispatch")>())
    .isTwinOfLastRun,
  dispatchMenuAction: mocks.dispatchMenuAction,
}));

vi.mock("@/shared/lib/shortcuts/registry", async (importActual) => {
  const actual = await importActual<typeof import("@/shared/lib/shortcuts/registry")>();
  const seeded: Record<string, object> = {
    "test.focused": { windowScope: "focused", satellite: mocks.runDone },
    "test.focused-forward": { windowScope: "focused", satellite: mocks.runForward },
    "test.focused-bare": { windowScope: "focused" },
    "viewer.toggle-terminal": { windowScope: "main" },
    "test.main": { windowScope: "main" },
  };
  return {
    ...actual,
    findShortcutAction: (id: string) =>
      id in seeded
        ? { id, ...seeded[id] }
        : id.startsWith("window.")
          ? actual.findShortcutAction(id)
          : undefined,
  };
});

import { TAB_ITEM_KIND } from "./item-key";
import {
  dispatchSatelliteMenuAction,
  MENU_ACTION_EVENT,
  satelliteKind,
  useMenuActionListener,
} from "./menu-listener";
import { installSliceSource, type SliceView } from "./slice";

let slice: SliceView | null = null;
installSliceSource({ current: () => slice, subscribe: () => () => {} });
const tabSlice: SliceView = {
  label: "pane-1",
  layoutRef: null,
  items: [{ kind: TAB_ITEM_KIND, team: "acme", id: "/notes/plan.md" }],
};

function click(id: string) {
  for (const handler of state.handlers) handler({ payload: id });
}

beforeEach(() => {
  state.label = "main";
  state.handlers = [];
  state.unlistened = 0;
  slice = tabSlice;
  mocks.order.length = 0;
  vi.clearAllMocks();
});

describe("useMenuActionListener", () => {
  it("registers once, on this window's webview handle, never through the global listen", async () => {
    const { unmount } = renderHook(() => useMenuActionListener());
    await vi.waitFor(() => expect(state.handlers).toHaveLength(1));
    expect(mocks.handleListen).toHaveBeenCalledTimes(1);
    expect(mocks.handleListen).toHaveBeenCalledWith(MENU_ACTION_EVENT);
    expect(MENU_ACTION_EVENT).toBe("menu:action");
    unmount();
    await vi.waitFor(() => expect(state.unlistened).toBe(1));
  });

  it("unlistens a registration that resolves after unmount", async () => {
    const { unmount } = renderHook(() => useMenuActionListener());
    unmount();
    await vi.waitFor(() => expect(state.unlistened).toBe(1));
  });

  it("in main, runs every action through dispatchMenuAction and forwards nothing", async () => {
    renderHook(() => useMenuActionListener());
    await vi.waitFor(() => expect(state.handlers).toHaveLength(1));
    act(() => {
      click("settings.open");
      click("viewer.toggle-terminal");
      click("panel:agents");
      click("does.not.exist");
    });
    expect(mocks.dispatchMenuAction.mock.calls).toEqual([
      ["settings.open"],
      ["viewer.toggle-terminal"],
      ["panel:agents"],
      ["does.not.exist"],
    ]);
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("in a satellite, forwards a main action to main once and does not run it", async () => {
    state.label = "pane-1";
    renderHook(() => useMenuActionListener());
    await vi.waitFor(() => expect(state.handlers).toHaveLength(1));
    act(() => click("viewer.toggle-terminal"));
    await vi.waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(mocks.emitTo).toHaveBeenCalledWith("main", "menu:action", "viewer.toggle-terminal");
    expect(mocks.dispatchMenuAction).not.toHaveBeenCalled();
  });

  it("a forwarded action delivered to main runs once and is not forwarded again", async () => {
    state.label = "pane-1";
    await dispatchSatelliteMenuAction("viewer.toggle-terminal");
    const [[target, event, id]] = mocks.emitTo.mock.calls as unknown as [[string, string, string]];
    expect([target, event]).toEqual(["main", "menu:action"]);

    state.label = "main";
    renderHook(() => useMenuActionListener());
    await vi.waitFor(() => expect(state.handlers).toHaveLength(1));
    act(() => click(id));
    expect(mocks.dispatchMenuAction).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchMenuAction).toHaveBeenCalledWith("viewer.toggle-terminal");
    expect(mocks.emitTo).toHaveBeenCalledTimes(1);
  });
});

describe("dispatchSatelliteMenuAction", () => {
  beforeEach(() => {
    state.label = "pane-1";
  });

  it("shows main before it forwards, once", async () => {
    await dispatchSatelliteMenuAction("test.main");
    expect(mocks.order).toEqual(["window_show_main", "emitTo test.main"]);
  });

  it("still forwards when showing main fails", async () => {
    mocks.windowShowMain.mockRejectedValueOnce(new Error("gone"));
    await dispatchSatelliteMenuAction("test.main");
    expect(mocks.emitTo).toHaveBeenCalledExactlyOnceWith("main", "menu:action", "test.main");
  });

  it("runs a focused action's runner in the satellite and does not forward it", async () => {
    await dispatchSatelliteMenuAction("test.focused");
    expect(mocks.runDone).toHaveBeenCalledExactlyOnceWith({ label: "pane-1", kind: "tab" });
    expect(mocks.windowShowMain).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
    expect(mocks.dispatchMenuAction).not.toHaveBeenCalled();
  });

  it.each(["test.focused-forward", "test.focused-bare"])(
    "shows main and forwards %s once",
    async (id) => {
      await dispatchSatelliteMenuAction(id);
      expect(mocks.order).toEqual(["window_show_main", `emitTo ${id}`]);
    },
  );

  it.each(["window.next", "window.show-main"])("never forwards %s", async (id) => {
    await dispatchSatelliteMenuAction(id);
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it.each(["viewer.toggle-terminal", "test.main", "panel:agents", "does.not.exist"])(
    "forwards %s to main once and does not run it",
    async (id) => {
      await dispatchSatelliteMenuAction(id);
      expect(mocks.emitTo).toHaveBeenCalledTimes(1);
      expect(mocks.emitTo).toHaveBeenCalledWith("main", "menu:action", id);
      expect(mocks.dispatchMenuAction).not.toHaveBeenCalled();
    },
  );

  it("forwards a panel id even when an action shares its name", async () => {
    await dispatchSatelliteMenuAction("panel:test.focused");
    expect(mocks.emitTo).toHaveBeenCalledWith("main", "menu:action", "panel:test.focused");
    expect(mocks.runDone).not.toHaveBeenCalled();
  });
});

describe("satelliteKind", () => {
  it("names a tab satellite and an empty one", () => {
    expect(satelliteKind(tabSlice)).toBe("tab");
    expect(satelliteKind({ ...tabSlice, items: [] })).toBe("empty");
  });

  it("names no runner's kind before the slice settles or for a layout", () => {
    expect(satelliteKind(null)).toBe("pending");
    expect(satelliteKind({ ...tabSlice, pending: true })).toBe("pending");
    expect(satelliteKind({ ...tabSlice, layoutRef: "layout-1" })).toBe("layout");
  });
});
