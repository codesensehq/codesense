// SPDX-License-Identifier: MIT
/**
 * The one-item host (`satellite-item-host.tsx`): an item whose kind has a renderer shows
 * full-window, alone, when the window has no layout; any other item is not mounted. The
 * `tab` kind (`satellite-tab-item.tsx`) renders through `renderViewer` with `main`'s props
 * under its caption bar, sets the window title, and sends its opens, its move back and its
 * close to the registry.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  setTitle: vi.fn(async (_title: string) => {}),
  renderViewer: vi.fn((_common: Record<string, unknown>, _md: Record<string, unknown>) => null),
}));

vi.mock("@/tauri/commands", () => ({
  getTilesEnabled: vi.fn(async () => true),
  windowCloseItem: vi.fn(async () => true),
  windowMoveItem: vi.fn(async () => ({ status: "started", moveId: "m1", target: "main" })),
  windowOpenInMain: vi.fn(async () => undefined),
  windowShowMain: vi.fn(async () => undefined),
  windowTeamContentRoot: vi.fn(async (team: string) => {
    if (team === "acme:docs") return ROOT;
    if (team === "acme:other") return "/home/me/work/acme/other/content";
    throw new Error("unknown_team");
  }),
}));
vi.mock("@/shared/lib/current-window", () => ({
  closeCurrentWindow: vi.fn(async () => {}),
  currentWindow: () => ({ setTitle: h.setTitle }),
  currentWebviewWindow: () => ({ listen: vi.fn(async () => () => {}) }),
  isMainWindow: () => false,
}));
vi.mock("@/shared/lib/render-viewer", () => ({
  renderViewer: (common: Record<string, unknown>, md: Record<string, unknown>) => {
    h.renderViewer(common, md);
    return <div data-testid="viewer">{String(common.filePath)}</div>;
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { registerMessageTab } from "@/features/weft/components/inbox-message-dashboard";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";
import {
  windowCloseItem,
  windowMoveItem,
  windowOpenInMain,
  windowShowMain,
} from "@/tauri/commands";

import type { ItemKey } from "./item-key";
import { resetMoveCommandsForTests } from "./move-commands";
import {
  registerSatelliteItemRenderer,
  resetSatelliteItemRenderersForTests,
  SatelliteItemHost,
} from "./satellite-item-host";
import { defaultSatelliteRenderer } from "./satellite-root";
import { tabItemName } from "./move-item";
import { SatelliteTabItem, satelliteItemTitle } from "./satellite-tab-item";

const ROOT = "/home/me/work/acme/docs/content";
const fake: ItemKey = { kind: "fake", team: "acme", id: "notes/plan.md" };
const unknown: ItemKey = { kind: "unregistered", team: "acme", id: "notes/plan.md" };
const tab = (id: string): ItemKey => ({ kind: "tab", team: "acme:docs", id });
const FILE = tab(`${ROOT}/notes/plan.ts`);
const DASHBOARD = tab(`${ROOT}/mockups.html`);
const STORY = tab(`${ROOT}/pages/release.md`);
const MESSAGE = tab("virtual://inbox-message/acme/mail/7/Ada");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetMoveCommandsForTests();
});

describe("SatelliteItemHost", () => {
  afterEach(() => resetSatelliteItemRenderersForTests());

  it("registers no kind of its own", () => {
    // The satellite root registers `tab`; the host alone has none.
    resetSatelliteItemRenderersForTests();
    const { container } = render(
      <SatelliteItemHost layoutRef={null} item={{ ...fake, kind: "tab" }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders a registered kind full-window with no tab strip", () => {
    registerSatelliteItemRenderer("fake", (item) => <p>body of {item.id}</p>);
    const { container } = render(<SatelliteItemHost layoutRef={null} item={fake} />);
    const host = container.querySelector("[data-satellite-item]");
    expect(host).toHaveClass("h-full", "w-full");
    expect(host?.children).toHaveLength(1);
    expect(screen.getByText("body of notes/plan.md")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("moves keyboard focus into the item as it mounts", () => {
    registerSatelliteItemRenderer("fake", () => <p>fake body</p>);
    const { container } = render(<SatelliteItemHost layoutRef={null} item={fake} />);
    expect(document.activeElement).toBe(container.querySelector("[data-satellite-item]"));
  });

  it("does not mount a key with no registered renderer", () => {
    registerSatelliteItemRenderer("fake", () => <p>fake body</p>);
    const { container } = render(<SatelliteItemHost layoutRef={null} item={unknown} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("leaves a window with a layout to the layout", () => {
    registerSatelliteItemRenderer("fake", () => <p>fake body</p>);
    const { container } = render(<SatelliteItemHost layoutRef="layout-1" item={fake} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing without an item", () => {
    registerSatelliteItemRenderer("fake", () => <p>fake body</p>);
    const { container } = render(<SatelliteItemHost layoutRef={null} item={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("refuses a second renderer for one kind", () => {
    registerSatelliteItemRenderer("fake", () => <p>first</p>);
    expect(() => registerSatelliteItemRenderer("fake", () => <p>second</p>)).toThrow(
      "a renderer for fake is already registered",
    );
  });
});

describe("a tab item", () => {
  it("is the kind the satellite root registers", async () => {
    resetSatelliteItemRenderersForTests();
    vi.resetModules();
    await import("./satellite-root");
    const host = await import("./satellite-item-host");
    render(<host.SatelliteItemHost layoutRef={null} item={MESSAGE} />);
    expect(document.querySelector("[data-satellite-caption]")).not.toBeNull();
  });

  beforeEach(() => {
    registerMessageTab();
    useFileRefreshStore.setState({
      fileRefreshKeys: {},
      lastChangedContextFile: {},
      contentRefreshKeys: {},
    });
  });

  const lastCommon = () => h.renderViewer.mock.calls.at(-1)?.[0];

  it.each([
    ["a file", FILE],
    ["a dashboard", DASHBOARD],
    ["a story page", STORY],
  ])(
    "%s renders through renderViewer with main's props once the team's root is known",
    async (_, item) => {
      render(<SatelliteTabItem item={item} />);
      await screen.findByTestId("viewer");
      expect(lastCommon()).toMatchObject({
        hostTeamKey: "acme:docs",
        filePath: item.id,
        refreshKey: 0,
        teamContentPath: ROOT,
      });
      expect(screen.queryByRole("tablist")).toBeNull();
    },
  );

  it("an inbox message renders at once, with no content root to wait for", () => {
    render(<SatelliteTabItem item={MESSAGE} />);
    expect(screen.getByTestId("viewer")).toBeInTheDocument();
    expect(lastCommon()).toMatchObject({ filePath: MESSAGE.id, hostTeamKey: "acme:docs" });
  });

  it("a file shows a quiet loading state, never an empty root, until the root is known", async () => {
    render(<SatelliteTabItem item={FILE} />);
    expect(document.querySelector("[data-satellite-loading]")).not.toBeNull();
    expect(h.renderViewer).not.toHaveBeenCalled();
    await screen.findByTestId("viewer");
    expect(h.renderViewer.mock.calls.every(([common]) => common.teamContentPath === ROOT)).toBe(
      true,
    );
  });

  it("a restored tab whose file was deleted still renders through the viewer, which shows not found", async () => {
    // Restore checks nothing: the item stays in its window and the viewer shows its own
    // not-found state, as in main.
    const gone = tab(`${ROOT}/notes/deleted.md`);
    render(<SatelliteTabItem item={gone} />);
    await screen.findByTestId("viewer");
    expect(lastCommon()).toMatchObject({ filePath: gone.id, teamContentPath: ROOT });
    expect(windowCloseItem).not.toHaveBeenCalled();
    expect(windowMoveItem).not.toHaveBeenCalled();
  });

  it("a team this app doesn't know shows that, and renders no viewer", async () => {
    render(<SatelliteTabItem item={{ ...FILE, team: "acme:gone" }} />);
    await screen.findByText(/This context repo isn’t available/);
    expect(h.renderViewer).not.toHaveBeenCalled();
  });

  it("reloads on a refresh for its team's content, not another team's", async () => {
    render(<SatelliteTabItem item={DASHBOARD} />);
    await screen.findByTestId("viewer");
    act(() => useFileRefreshStore.setState({ contentRefreshKeys: { "team:acme:other": 4 } }));
    expect(lastCommon()?.refreshKey).toBe(0);
    act(() => useFileRefreshStore.setState({ contentRefreshKeys: { "team:acme:docs": 1 } }));
    expect(lastCommon()?.refreshKey).toBe(1);
  });

  it("sends an open to main, relative to the team's root, with its options", async () => {
    render(<SatelliteTabItem item={DASHBOARD} />);
    await screen.findByTestId("viewer");
    const onNavigate = lastCommon()?.onNavigate as (
      path: string,
      options?: { openInNewTab?: boolean; hash?: string },
    ) => void;
    await act(async () => onNavigate(`${ROOT}/plans/a.html`, { openInNewTab: true, hash: "#x" }));
    expect(windowOpenInMain).toHaveBeenCalledExactlyOnceWith({
      team: "acme:docs",
      path: "plans/a.html",
      openInNewTab: true,
      hash: "#x",
    });
  });

  it("titles the window with the item's name and its context repo", async () => {
    expect(satelliteItemTitle(DASHBOARD, "docs")).toBe("mockups.html · docs");
    expect(satelliteItemTitle(STORY, "docs")).toBe("release.md · docs");
    expect(satelliteItemTitle(FILE, "docs")).toBe("plan.ts · docs");
    expect(tabItemName(MESSAGE)).toBe("Message from Ada");
    expect(satelliteItemTitle(MESSAGE, "")).toBe("Message from Ada");
    render(<SatelliteTabItem item={DASHBOARD} />);
    expect(h.setTitle).toHaveBeenCalledWith("mockups.html · acme");
    await screen.findByTestId("viewer");
  });
});

describe("the caption bar", () => {
  async function openMenu(item: ItemKey) {
    render(<SatelliteTabItem item={item} />);
    const caption = document.querySelector("[data-satellite-caption]");
    expect(caption).toHaveAttribute("data-tauri-drag-region");
    expect(caption).toHaveTextContent("mockups.html");
    expect(caption?.querySelector("[data-satellite-scope]")).toHaveTextContent("acme");
    const trigger = screen.getByRole("button", { name: "Actions for mockups.html" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    return screen.findByRole("menu");
  }

  it("offers Move into Main Window and Close, and nothing else", async () => {
    const menu = await openMenu(DASHBOARD);
    const items = Array.from(menu.querySelectorAll("[role=menuitem]")).map((i) => i.textContent);
    expect(items).toEqual(["Move into Main Window", "Close"]);
  });

  it("Close shows the close action's key once one is bound", async () => {
    useShortcutsStore.setState({ shortcuts: { "window.close-item": "CmdOrCtrl+W" } });
    try {
      await openMenu(DASHBOARD);
      const close = screen.getByRole("menuitem", { name: /Close/ });
      expect(close.textContent).not.toBe("Close");
    } finally {
      useShortcutsStore.setState({ shortcuts: {} });
    }
  });

  it("Move into Main Window moves the item to main", async () => {
    await openMenu(DASHBOARD);
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: /Move into Main/ })),
    );
    await vi.waitFor(() =>
      expect(windowMoveItem).toHaveBeenCalledExactlyOnceWith(DASHBOARD, "main"),
    );
  });

  it("Close drops the item through window_close_item and moves nothing", async () => {
    await openMenu(DASHBOARD);
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: /Close/ })));
    expect(windowCloseItem).toHaveBeenCalledExactlyOnceWith(DASHBOARD);
    expect(windowMoveItem).not.toHaveBeenCalled();
  });
});

describe("after Close", () => {
  it("the empty window offers Go to main window and Close window", () => {
    render(<>{defaultSatelliteRenderer({ state: "empty", windowNumber: 2 })}</>);
    expect(screen.getByText("Nothing in this window")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to main window" }));
    expect(windowShowMain).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Close window" })).toBeInTheDocument();
  });
});
