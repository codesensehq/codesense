// SPDX-License-Identifier: MIT
/**
 * The composers submit the person's own line; injection submits an agent's or a page's, which
 * the host refuses while the session waits on a permission ask.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { source } = vi.hoisted(() => ({
  source: {
    writePty: vi.fn(async () => undefined),
    submitPtyLine: vi.fn(async () => ({ submitted: true })),
    terminalLaunchActivityLine: vi.fn(async () => ({ submitted: true })),
    sessionIsIdle: vi.fn(async () => true),
  },
}));

vi.mock("@/features/viewer/lib/cli-workspace/transport/terminal-session-source", () => source);
vi.mock("@/features/viewer/lib/cli-workspace/store/viewer-access", () => ({
  getViewerState: () => ({ terminalLayout: {}, aiStatusBySession: {} }),
  selectTabBySessionId: () => ({ exit: undefined }),
  promptIdentityFromRepoPath: () => undefined,
  subscribeViewerState: () => () => undefined,
}));

import { injectAgentLine } from "@/shared/lib/agent-session-injection";
import { sendTextToSession } from "@/shared/lib/send-to-terminal";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("who a submitted line comes from", () => {
  it("a composer's line is the person's", async () => {
    await sendTextToSession("s1", "hi", { submit: true, focusVisibleTerminal: false });
    expect(source.submitPtyLine).toHaveBeenCalledWith("s1", "hi", { origin: "person" });
  });

  it("an injected line is an agent's", async () => {
    await injectAgentLine("s1", "go", undefined, { gate: "none", submit: true });
    expect(source.submitPtyLine).toHaveBeenCalledWith("s1", "go", { origin: "agent" });
  });
});
