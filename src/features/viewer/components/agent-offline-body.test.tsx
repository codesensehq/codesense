// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  openMachines: vi.fn(),
  connect: vi.fn(async () => ({})),
  stop: vi.fn(),
}));
vi.mock("@/features/shell/machines-virtual-tab", () => ({ openMachines: spies.openMachines }));
vi.mock("@/features/machines/lib/machine-actions", () => ({
  connectMachineFor: spies.connect,
}));
vi.mock("../lib/agent-stop-action", () => ({ stopAgent: spies.stop }));
vi.mock("../lib/agent-last-lines", () => ({
  useTerminalLastLines: () => ["building…", "step 4 of 9"],
}));

import { stopItemRule } from "../lib/tile-problems";
import { AgentOfflineBody, AgentOfflineTile } from "./agent-offline-body";

const props = (over = {}) => ({
  agent: "dev",
  machine: "studio",
  lastLines: ["building…", "step 4 of 9"] as string[] | null,
  retrying: false,
  onRetry: vi.fn(),
  onMachineSettings: vi.fn(),
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("AgentOfflineBody", () => {
  it("greys its last lines and says the machine is offline and it may still run there", () => {
    render(<AgentOfflineBody {...props()} />);
    const body = screen.getByRole("group", { name: "dev on studio, offline" });
    expect(body.getAttribute("data-tile-problem")).toBe("agent-offline");
    expect(screen.getByTestId("tile-problem-headline").textContent).toBe("dev on studio, offline");
    const lines = screen.getByTestId("agent-offline-last-lines");
    expect(lines.textContent).toBe("building…\nstep 4 of 9");
    expect(lines.dataset.greyed).toBe("true");
    expect(screen.getByTestId("agent-offline-reason").textContent).toBe(
      "studio is offline. It may still be running there.",
    );
    expect(screen.getByRole("img", { name: "Machine offline" })).toBeTruthy();
  });

  it("with no earlier read, says the machine is offline and shows no lines", () => {
    render(<AgentOfflineBody {...props({ lastLines: null })} />);
    expect(screen.queryByTestId("agent-offline-last-lines")).toBeNull();
    expect(screen.getByTestId("agent-offline-reason").textContent).toBe(
      "studio is offline. It may still be running there.",
    );
  });

  it("offers Retry first, then Machine settings", () => {
    const p = props();
    render(<AgentOfflineBody {...p} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Retry",
      "Machine settings",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Machine settings" }));
    expect(p.onRetry).toHaveBeenCalledTimes(1);
    expect(p.onMachineSettings).toHaveBeenCalledTimes(1);
  });

  it("holds Retry while one is in flight", () => {
    const p = props({ retrying: true });
    render(<AgentOfflineBody {...p} />);
    const retry = screen.getByRole("button", { name: "Retrying…" });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(p.onRetry).not.toHaveBeenCalled();
  });

  it("keeps the ⋯ Stop… dimmed with the machine's reason (the Stop… rule)", () => {
    expect(stopItemRule({ kind: "offline", machine: "studio" })).toEqual({
      shown: true,
      disabled: true,
      reason: "studio is offline: it can be stopped once it reconnects.",
    });
  });
});

describe("AgentOfflineTile", () => {
  const tile = () =>
    render(<AgentOfflineTile agent="dev" machine="studio" machineId="m-7" sessionId="tab-1" />);

  it("Machine settings opens Machines with this machine's row picked", () => {
    tile();
    fireEvent.click(screen.getByRole("button", { name: "Machine settings" }));
    expect(spies.openMachines).toHaveBeenCalledWith("m-7");
  });

  it("Retry reconnects the machine and stops nothing", async () => {
    tile();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(spies.connect).toHaveBeenCalledWith("m-7");
    expect(spies.stop).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("says why a Retry failed, in place", async () => {
    spies.connect.mockRejectedValueOnce(new Error("host unreachable"));
    tile();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(screen.getByRole("alert").textContent).toBe("Couldn't reach studio: host unreachable");
  });

  it("has no Retry target with no machine id, so it offers Machine settings only", () => {
    render(<AgentOfflineTile agent="dev" machine="studio" machineId={null} sessionId="tab-1" />);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Machine settings" }));
    expect(spies.openMachines).toHaveBeenCalledWith(undefined);
  });
});
