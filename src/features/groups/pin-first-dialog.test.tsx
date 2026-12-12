// SPDX-License-Identifier: MIT
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { read, write } = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
}));
vi.mock("@/shared/stores/window-pins", () => ({
  WINDOW_PINS_MAX: 64,
  readWindowPins: read,
  writeWindowPins: write,
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
const tiles = vi.hoisted(() => ({ open: vi.fn(() => true) }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles: tiles.open,
}));
const status = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/shared/stores/status-line-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/status-line-store")>()),
  postStatusLine: status.post,
}));

import { resetAgentOpensForTests, useAgentOpensStore } from "./agent-opens-store";
import { PIN_FIRST_FULL_LINE, PinFirstDialog } from "./pin-first-dialog";
import { BAR_FULL_LINE, usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

const KEY = "dashboard:team:other:ops/board";

beforeEach(() => {
  resetAgentOpensForTests();
  read.mockReset().mockResolvedValue(["doc:acme:core/README.md"]);
  write.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

const ask = () =>
  act(() => useAgentOpensStore.getState().askPin({ tileKey: KEY, repo: "other", agent: "dev" }));

describe("the pin-first confirm", () => {
  it("renders nothing until an open is held", () => {
    render(<PinFirstDialog />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks to pin the dashboard from its repo", () => {
    render(<PinFirstDialog />);
    ask();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Pin board from other?");
    expect(screen.getByRole("button", { name: "Pin" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("Pin writes the window's pins with the key appended, and closes", async () => {
    const user = userEvent.setup();
    render(<PinFirstDialog />);
    ask();
    await user.click(screen.getByRole("button", { name: "Pin" }));
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledWith(["doc:acme:core/README.md", KEY]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(useAgentOpensStore.getState().pinFirst).toBeNull();
  });

  it("Cancel writes nothing", async () => {
    const user = userEvent.setup();
    render(<PinFirstDialog />);
    ask();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("the pin-first confirm with the right slot on", () => {
  beforeEach(() => {
    tiles.open.mockClear();
    status.post.mockClear();
    usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
  });
  afterEach(() => {
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });

  it("Pin only writes the allowlist: no tile opens and the bar's pins are not touched", async () => {
    const user = userEvent.setup();
    render(<PinFirstDialog />);
    ask();
    await user.click(screen.getByRole("button", { name: "Pin" }));
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(["doc:acme:core/README.md", KEY]));
    expect(tiles.open).not.toHaveBeenCalled();
    expect(usePinnedEdge.getState().pins).toEqual([]);
  });

  it("a full allowlist says to turn the right slot off to manage it, not the bar's line", async () => {
    write.mockResolvedValue({ refused: "full" });
    const user = userEvent.setup();
    render(<PinFirstDialog />);
    ask();
    await user.click(screen.getByRole("button", { name: "Pin" }));
    await vi.waitFor(() =>
      expect(status.post).toHaveBeenCalledWith(
        expect.objectContaining({ text: PIN_FIRST_FULL_LINE }),
      ),
    );
    expect(PIN_FIRST_FULL_LINE).toBe(
      "This window allows 64 pinned items for agents. Turn the right slot off to manage them.",
    );
    expect(status.post).not.toHaveBeenCalledWith(expect.objectContaining({ text: BAR_FULL_LINE }));
  });
});
