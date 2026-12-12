// SPDX-License-Identifier: MIT
/**
 * Bringing a window forward repaints nothing. A window `focus` event, and a `window_focus` call
 * from a Go to Window row in `main`'s palette, each leave the satellite item host's render
 * count, the stores and the `window_list` reads where they were; the only write a row makes is
 * the palette closing itself. A key a satellite forwards shows `main` and repaints nothing in the
 * satellite; in `main` it repaints only what its action touches.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, Profiler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetContentFileIndexForTests } from "@/shared/lib/pipeline-graph/content-scan-queue";
import { useOrgStore } from "@/shared/stores/org-store";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { Org } from "@/shared/types/domain";
import { windowFocus, windowList, windowShowMain, type WindowRow } from "@/tauri/commands";
import { emitTo } from "@tauri-apps/api/event";
import { dispatchMenuAction } from "@/app/menu-action-dispatch";

import type { ItemKey } from "./item-key";
import { dispatchSatelliteMenuAction } from "./menu-listener";
import {
  registerSatelliteItemRenderer,
  resetSatelliteItemRenderersForTests,
  SatelliteItemHost,
} from "./satellite-item-host";

vi.mock("@/tauri/commands", async () => {
  const actual = await vi.importActual<typeof import("@/tauri/commands")>("@/tauri/commands");
  return {
    ...actual,
    listContextFiles: vi.fn(async () => []),
    listAttachmentsByRemote: vi.fn(async () => new Map()),
    windowList: vi.fn(),
    windowFocus: vi.fn(async () => {}),
    windowShowMain: vi.fn(async () => {}),
  };
});
vi.mock("@tauri-apps/api/event", async () => {
  const actual =
    await vi.importActual<typeof import("@tauri-apps/api/event")>("@tauri-apps/api/event");
  return { ...actual, listen: vi.fn(async () => () => {}), emitTo: vi.fn(async () => {}) };
});

import { CommandPaletteMount } from "@/features/home-base/command-palette/command-palette-mount";

const mockWindowList = vi.mocked(windowList);
const mockWindowFocus = vi.mocked(windowFocus);
const mockWindowShowMain = vi.mocked(windowShowMain);
const mockEmitTo = vi.mocked(emitTo);

const ITEM: ItemKey = { kind: "probe", team: "acme:docs", id: "notes/plan.md" };

const ROWS: WindowRow[] = [
  { label: "main", kind: "main", title: "CodeSense", number: 1 },
  { label: "pane-1", kind: "satellite", title: "Release prep", number: 2 },
];

const ORG: Org = {
  slug: "acme",
  display_name: "Acme",
  created_at: "2026-01-01T00:00:00Z",
  remote_url: null,
  config_flags: {} as Org["config_flags"],
  people: [],
  teams: [],
  org_root: "/home/.codesense/users/42/orgs/acme",
};

/** Counts renders of whatever it wraps. */
function probe(children: ReactNode) {
  const renders = { count: 0 };
  const tree = createElement(
    Profiler,
    {
      id: "probe",
      onRender: () => {
        renders.count += 1;
      },
    },
    children,
  );
  return { renders, tree };
}

/** Records each store write by store and changed key. */
function recordWrites(): { writes: string[]; stop: () => void } {
  const writes: string[] = [];
  const stores = { ui: useUiStore, viewer: useViewerStore, org: useOrgStore };
  const stops = Object.entries(stores).map(([name, store]) =>
    (store.subscribe as (l: (s: object, p: object) => void) => () => void)((next, prev) => {
      const changed = Object.keys(next).filter(
        (k) => (next as Record<string, unknown>)[k] !== (prev as Record<string, unknown>)[k],
      );
      writes.push(`${name}:${changed.join(",")}`);
    }),
  );
  stops.push(
    useShortcutsStore.subscribe(() => {
      writes.push("shortcuts");
    }),
  );
  return { writes, stop: () => stops.forEach((s) => s()) };
}

beforeEach(() => {
  resetContentFileIndexForTests();
  registerSatelliteItemRenderer("probe", (item) => createElement("p", null, `body of ${item.id}`));
  mockWindowList.mockReset().mockResolvedValue(ROWS);
  mockWindowFocus.mockClear();
  mockWindowShowMain.mockClear();
  mockEmitTo.mockClear();
  useShortcutsStore.setState({ shortcuts: {} });
  useOrgStore.setState({ orgs: [ORG], activeOrgSlug: "acme", activeTeamName: null });
  useUiStore.setState({ commandPaletteOpen: false });
});

afterEach(() => {
  cleanup();
  resetSatelliteItemRenderersForTests();
});

describe("bringing a window forward repaints nothing", () => {
  it("a window focus event leaves the satellite host, the stores and window_list alone", () => {
    const { renders, tree } = probe(
      createElement(SatelliteItemHost, { layoutRef: null, item: ITEM }),
    );
    render(tree);
    expect(screen.getByText("body of notes/plan.md")).toBeInTheDocument();
    const before = renders.count;
    expect(before).toBeGreaterThan(0);
    const { writes, stop } = recordWrites();

    act(() => {
      window.dispatchEvent(new FocusEvent("blur"));
      window.dispatchEvent(new FocusEvent("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    stop();
    expect(renders.count).toBe(before);
    expect(writes).toEqual([]);
    expect(mockWindowList).not.toHaveBeenCalled();
  });

  it("a Go to Window row calls window_focus and nothing repaints but the palette closing", async () => {
    const host = probe(createElement(SatelliteItemHost, { layoutRef: null, item: ITEM }));
    render(createElement("div", null, host.tree, createElement(CommandPaletteMount)));
    act(() => useUiStore.setState({ commandPaletteOpen: true }));
    const row = await screen.findByText("Go to Window ▸ Release prep");
    await waitFor(() => expect(mockWindowList).toHaveBeenCalledTimes(1));

    const hostBefore = host.renders.count;
    const { writes, stop } = recordWrites();
    act(() => fireEvent.click(row));
    // The window gains focus as the OS brings it forward.
    act(() => window.dispatchEvent(new FocusEvent("focus")));
    stop();

    expect(mockWindowFocus).toHaveBeenCalledExactlyOnceWith("pane-1");
    expect(host.renders.count).toBe(hostBefore);
    expect(writes).toEqual(["ui:commandPaletteOpen"]);
    expect(mockWindowList).toHaveBeenCalledTimes(1);
  });

  it("reads window_list again each time the palette opens", async () => {
    render(createElement(CommandPaletteMount));
    act(() => useUiStore.setState({ commandPaletteOpen: true }));
    await waitFor(() => expect(mockWindowList).toHaveBeenCalledTimes(1));
    act(() => useUiStore.setState({ commandPaletteOpen: false }));
    mockWindowList.mockResolvedValue([ROWS[0]!]);
    act(() => useUiStore.setState({ commandPaletteOpen: true }));
    await waitFor(() => expect(mockWindowList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Go to Window/)).toBeNull());
    expect(screen.queryByText("Next Window")).toBeNull();
  });

  it("a forwarded key shows main, repaints nothing in the satellite, and in main only its action's", async () => {
    // The satellite: ⌘⇧P needs main's palette, so it shows main and forwards.
    const satellite = probe(createElement(SatelliteItemHost, { layoutRef: null, item: ITEM }));
    const { unmount } = render(satellite.tree);
    const satelliteBefore = satellite.renders.count;
    let recorded = recordWrites();
    await act(() => dispatchSatelliteMenuAction("nav.open-command-palette", "key"));
    recorded.stop();

    expect(mockWindowShowMain).toHaveBeenCalledTimes(1);
    expect(mockEmitTo).toHaveBeenCalledExactlyOnceWith("main", "menu:action", {
      id: "nav.open-command-palette",
      source: "menu",
    });
    expect(satellite.renders.count).toBe(satelliteBefore);
    expect(recorded.writes).toEqual([]);
    expect(mockWindowList).not.toHaveBeenCalled();
    unmount();

    // Main: the forwarded id opens the palette, and a host it also draws stays put.
    const host = probe(createElement(SatelliteItemHost, { layoutRef: null, item: ITEM }));
    const palette = probe(createElement(CommandPaletteMount));
    render(createElement("div", null, host.tree, palette.tree));
    const hostBefore = host.renders.count;
    const paletteBefore = palette.renders.count;
    recorded = recordWrites();
    const forwarded = mockEmitTo.mock.calls[0]![2] as { id: string; source: "menu" | "frame" };
    act(() => dispatchMenuAction(forwarded.id, forwarded.source));
    recorded.stop();

    expect(host.renders.count).toBe(hostBefore);
    expect(palette.renders.count).toBeGreaterThan(paletteBefore);
    expect(recorded.writes).toEqual(["ui:commandPaletteOpen"]);
  });
});
