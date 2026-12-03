// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => ({ resolve: (_: unknown) => {}, reject: (_: unknown) => {} }));

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  agentSave: vi.fn(
    () =>
      new Promise((resolve, reject) => {
        save.resolve = resolve;
        save.reject = reject;
      }),
  ),
}));
vi.mock("../lib/agent-definitions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/agent-definitions")>()),
  readAgentDefinitions: vi.fn(async () => {}),
}));

import type { AgentForm, AgentRow } from "@/tauri/commands";

import { useAgentsStore } from "./agents-store";

const row = (key: string, name: string) => ({ key, name, description: "d" }) as AgentRow;

describe("saveAgent", () => {
  beforeEach(() => useAgentsStore.setState({ rows: [row("a", "Ada"), row("b", "Bo")] }));

  it("shows an edit on its own row at once and leaves the other rows' objects alone", async () => {
    const [, b] = useAgentsStore.getState().rows!;
    const done = useAgentsStore
      .getState()
      .saveAgent({ key: "a", name: "Ada Two", description: "d" } as AgentForm, 3);
    const rows = useAgentsStore.getState().rows!;
    expect(rows[0].name).toBe("Ada Two");
    expect(rows[1]).toBe(b);
    save.resolve({ outcome: "conflict" });
    await done;
  });
});
