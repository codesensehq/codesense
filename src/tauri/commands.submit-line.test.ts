// SPDX-License-Identifier: MIT
/**
 * A submitted line names who it comes from, so the host refuses an agent's while the session
 * waits on a permission ask and writes the person's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { submitPtyLine } from "./commands";

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({ submitted: true });
});

describe("submitPtyLine", () => {
  it("sends a line as an agent's unless it is the person's", async () => {
    await submitPtyLine("s1", "go");
    await submitPtyLine("s1", "hi", { origin: "person" });
    expect(mockInvoke.mock.calls.map(([command, args]) => [command, args.origin])).toEqual([
      ["submit_pty_line", "agent"],
      ["submit_pty_line", "person"],
    ]);
  });
});
