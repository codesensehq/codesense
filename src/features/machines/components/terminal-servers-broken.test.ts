// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { MachineSummary } from "@/tauri/commands";

import { brokenLabel, brokenTerminalServers } from "./terminal-servers-notice";

const machine = (id: string, status: MachineSummary["status"]) =>
  ({ machineId: id, status }) as unknown as MachineSummary;

describe("brokenTerminalServers", () => {
  it("counts only servers that are actually broken, not an older build that still works", () => {
    const machines = [
      machine("ok", { state: "connected", workspaces: 1 }),
      machine("older", { state: "connected", workspaces: 1, terminalServerUpdate: true }),
      machine("gone", { state: "unreachable", lastReachedAtMs: 1, attempt: 2, retryInSecs: 5 }),
      machine("failed", { state: "connectionFailed", lastError: "refused" }),
      machine("auth", { state: "authFailed", reason: "denied" }),
      machine("key", { state: "hostKeyChanged", pinnedFp: "a", presentedFp: "b" }),
      machine("missing", { state: "notInstalled" }),
      machine("idle", { state: "idle" }),
      machine("retrying", { state: "reconnecting", attempt: 1 }),
    ];
    expect(brokenTerminalServers(machines).map((m) => m.machineId)).toEqual([
      "gone",
      "failed",
      "auth",
      "key",
      "missing",
    ]);
    expect(brokenTerminalServers(null)).toEqual([]);
  });

  it("names one or several", () => {
    expect(brokenLabel(1)).toBe("1 terminal server isn't working");
    expect(brokenLabel(3)).toBe("3 terminal servers aren't working");
  });
});
