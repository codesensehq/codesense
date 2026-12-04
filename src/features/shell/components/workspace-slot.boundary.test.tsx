// SPDX-License-Identifier: MIT
/**
 * A crash in the slot's workspace (the CLI or its tiles) is caught inside the slot: the strip, the
 * way to switch workspaces, stays on screen, and the retry rebuilds only the workspace.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const cli = vi.hoisted(() => ({ throws: true }));
vi.mock("@/features/viewer/components/global-cli", () => ({
  GlobalCli: () => {
    if (cli.throws) throw new Error("cli crashed");
    return <div data-testid="cli" />;
  },
}));

import { WorkspaceSlot } from "./workspace-slot";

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
    <WorkspaceSlot
      place="bottom"
      teamKey="acme:alpha"
      asSlot
      hostTiles
      strip={<nav data-testid="strip" />}
    />,
  );
  expect(screen.getByTestId("strip")).toBeInTheDocument();
  expect(screen.queryByTestId("cli")).toBeNull();
  cli.throws = false;
  fireEvent.click(screen.getByRole("button", { name: /retry/i }));
  expect(screen.getByTestId("cli")).toBeInTheDocument();
  expect(screen.getByTestId("strip")).toBeInTheDocument();
});
