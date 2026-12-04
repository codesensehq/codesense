// SPDX-License-Identifier: MIT
/**
 * A narrow window: under a 500 px bar row the right bar folds to its rail and says why, and the
 * toggle, a pin or ⌘J opens it over the tiles at its 220 px floor, with no handle. The fold and the
 * overlay are drawn only: `rightPaneOpen` and `rightPaneRatio` stay as saved and nothing is
 * persisted.
 */
import { act, fireEvent, renderHook, screen, within } from "@testing-library/react";

import { render } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backend, resetWorld } from "./pinned-edge.test-util";

vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { backend } = await import("./pinned-edge.test-backend");
  return { tilesEnabled: async () => backend.flag };
});
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...(await import("./pinned-edge.test-backend")).commandsMock,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));

import { PinnedEdge } from "./pinned-edge";
import { RightBarColumn, RightBarOverlaySlot, useMainRowWidth } from "./right-bar";
import {
  BAR_FOLD_KEY,
  openLastPinOverlay,
  setBarFolded,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import { barFoldsAt, holdHostedRow, useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

const persistState = vi.fn();

beforeEach(() => {
  resetWorld();
  resetStatusLineForTests();
  persistState.mockClear();
  backend.pins = ["notes:scratch", "file:usage.md"];
  useViewerStore.setState({ rightPaneOpen: true, rightPaneRatio: 0.4, persistState });
  useRightBarDock.setState({ mainRow: 520 });
});
afterEach(() => useRightBarDock.setState(useRightBarDock.getInitialState(), true));

async function narrow() {
  render(
    <>
      <RightBarColumn />
      <RightBarOverlaySlot />
      <PinnedEdge />
    </>,
  );
  const rail = await screen.findByRole("complementary", { name: "Pinned" });
  await within(rail).findByRole("button", { name: "file:usage.md, pinned" });
  act(() => setBarFolded(barFoldsAt(520)));
  return rail;
}

it("folds when the bar row is under 500 px once the nav has folded: a 532 px main row docks", () => {
  expect(barFoldsAt(531)).toBe(true);
  expect(barFoldsAt(532)).toBe(false);
});

it("with no tile host to fold the nav, counts the nav as drawn: a 240 px nav folds a 771 px row", () => {
  expect(barFoldsAt(771, 240)).toBe(true);
  expect(barFoldsAt(772, 240)).toBe(false);
});

it("folds the bar in a view with no tile host from the main row and the nav as drawn", async () => {
  const row = document.createElement("div");
  row.getBoundingClientRect = () => ({ width: 700 }) as DOMRect;
  const ref = { current: row };
  const { rerender } = renderHook(({ navPx }) => useMainRowWidth(ref, true, navPx), {
    initialProps: { navPx: 240 },
  });
  await act(async () => {});
  expect(usePinnedEdge.getState().folded).toBe(true);
  expect(useRightBarDock.getState()).toMatchObject({ mainRow: 700, navPx: 240 });
  // A tile host folds the nav first, so the same row docks; so does a view whose nav is folded.
  act(() => useRightBarDock.setState({ hosted: true }));
  expect(usePinnedEdge.getState().folded).toBe(false);
  act(() => useRightBarDock.setState({ hosted: false }));
  expect(usePinnedEdge.getState().folded).toBe(true);
  rerender({ navPx: 0 });
  expect(usePinnedEdge.getState().folded).toBe(false);
});

it("with main as the slot, its host's remount at boot keeps the row hosted: a 700 px row docks", async () => {
  useViewerStore.setState({
    terminalLayout: {
      ...useViewerStore.getState().terminalLayout,
      bottomSlot: true,
      mainSlot: true,
    },
  });
  const row = document.createElement("div");
  row.getBoundingClientRect = () => ({ width: 700 }) as DOMRect;
  renderHook(() => useMainRowWidth({ current: row }, true, 240));
  await act(async () => {});
  // The host first mounts in the bottom, then in main once the setting lands; the new host's hold
  // lands before the old one's release.
  let bottomHost = () => {};
  let mainHost = () => {};
  act(() => {
    bottomHost = holdHostedRow();
  });
  act(() => {
    mainHost = holdHostedRow();
  });
  act(() => bottomHost());
  expect(useRightBarDock.getState().hosted).toBe(true);
  expect(usePinnedEdge.getState().folded).toBe(false);
  // A release twice counts once; the last host's release unhosts the row.
  act(() => bottomHost());
  expect(useRightBarDock.getState().hosted).toBe(true);
  act(() => mainHost());
  expect(useRightBarDock.getState().hosted).toBe(false);
  expect(usePinnedEdge.getState().folded).toBe(true);
});

it("folded, a nav toggle or a grid change that keeps it folded leaves the overlay open and says nothing again", async () => {
  const rail = await narrow();
  const row = document.createElement("div");
  row.getBoundingClientRect = () => ({ width: 500 }) as DOMRect;
  const ref = { current: row };
  const { rerender } = renderHook(({ navPx }) => useMainRowWidth(ref, true, navPx), {
    initialProps: { navPx: 240 },
  });
  await act(async () => {});
  fireEvent.click(within(rail).getByRole("button", { name: /^Right bar/ }));
  expect(usePinnedEdge.getState()).toMatchObject({ folded: true, overlay: true });
  act(() => resetStatusLineForTests());
  rerender({ navPx: 0 });
  act(() => useRightBarDock.setState({ hosted: true }));
  rerender({ navPx: 240 });
  expect(usePinnedEdge.getState()).toMatchObject({ folded: true, overlay: true });
  expect(useRightBarDock.getState()).toMatchObject({ mainRow: 500, navPx: 240 });
  expect(getStatusLineState().line).toBeNull();
});

describe("folded", () => {
  it("draws no docked bar and says why, in frame A's words, under one key", async () => {
    usePinnedEdge.setState({ open: "notes:scratch" });
    const rail = await narrow();
    expect(screen.queryByTestId("right-bar")).toBeNull();
    expect(getStatusLineState().line).toMatchObject({
      key: BAR_FOLD_KEY,
      text: "Right bar folded: the window is too narrow to dock it. Below 530 px it opens over your tiles.",
    });
    const toggle = within(rail).getByRole("button", {
      name: "Right bar, opens over the tiles: window too narrow to dock it",
    });
    expect(toggle.title).toBe("Open over the tiles: window too narrow to dock");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("the toggle opens it over the tiles at 220 px, with no handle, and announces it", async () => {
    const rail = await narrow();
    fireEvent.click(within(rail).getByRole("button", { name: /^Right bar/ }));
    expect(usePinnedEdge.getState()).toMatchObject({ overlay: true, open: "notes:scratch" });
    const over = document.querySelector<HTMLElement>('[data-right-bar="over"]')!;
    expect(over.style.width).toBe("220px");
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Right bar open over your tiles. Esc or a click outside closes it.",
    );
    expect(
      within(rail).getByRole("button", { name: "Right bar, open over the tiles" }),
    ).toBeTruthy();
    // A press while folded says why again, replacing the line rather than adding one.
    expect(getStatusLineState().line?.key).toBe(BAR_FOLD_KEY);
  });

  it("closes on ⌘J, on Esc and once the row is wide enough again", async () => {
    const rail = await narrow();
    act(() => openLastPinOverlay());
    expect(usePinnedEdge.getState().overlay).toBe(true);
    act(() => openLastPinOverlay());
    expect(usePinnedEdge.getState().overlay).toBe(false);
    fireEvent.click(within(rail).getByRole("button", { name: /^file:usage\.md/ }));
    expect(usePinnedEdge.getState()).toMatchObject({ overlay: true, open: "file:usage.md" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(usePinnedEdge.getState().overlay).toBe(false);
    act(() => openLastPinOverlay());
    act(() => setBarFolded(barFoldsAt(900)));
    expect(usePinnedEdge.getState().overlay).toBe(false);
  });

  it("writes nothing the docked bar keeps, and persists nothing", async () => {
    const rail = await narrow();
    fireEvent.click(within(rail).getByRole("button", { name: /^Right bar/ }));
    fireEvent.click(within(rail).getByRole("button", { name: /^file:usage\.md/ }));
    act(() => openLastPinOverlay());
    act(() => setBarFolded(false));
    expect(useViewerStore.getState()).toMatchObject({ rightPaneOpen: true, rightPaneRatio: 0.4 });
    expect(persistState).not.toHaveBeenCalled();
  });
});
