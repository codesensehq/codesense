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

import { resetAgentOpensForTests, useAgentOpensStore } from "./agent-opens-store";
import { PinFirstDialog } from "./pin-first-dialog";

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
