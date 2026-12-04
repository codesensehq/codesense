// SPDX-License-Identifier: MIT
/**
 * A crash in the slot's workspace (the CLI or its tiles) is caught inside the slot: the strip, the
 * way to switch workspaces, stays on screen, and the retry rebuilds only the workspace.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SlotFrame } from "./slot-frame";

const cli = { throws: true };
/** The slot's workspace: the CLI, crashing while `cli.throws`. */
function Cli() {
  if (cli.throws) throw new Error("cli crashed");
  return <div data-testid="cli" />;
}

beforeEach(() => {
  cli.throws = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps the strip when the workspace crashes, and its retry brings the workspace back", () => {
  render(
    <SlotFrame
      area="bottom"
      label="Bottom"
      teamKey="acme:alpha"
      asSlot
      strip={<nav data-testid="strip" />}
    >
      <Cli />
    </SlotFrame>,
  );
  expect(screen.getByTestId("strip")).toBeInTheDocument();
  expect(screen.queryByTestId("cli")).toBeNull();
  cli.throws = false;
  fireEvent.click(screen.getByRole("button", { name: /retry/i }));
  expect(screen.getByTestId("cli")).toBeInTheDocument();
  expect(screen.getByTestId("strip")).toBeInTheDocument();
});
