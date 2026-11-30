// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { SessionListRow } from "@/tauri/commands";

import {
  agentKeyOfHandle,
  handleOfAgentKey,
  sessionOfAgentKey,
  terminalTileKeyOf,
} from "./session-of-agent-key";

const KEY = "agent:acme:core/dev";
const HANDLE = "_worker/acme/core/dev";

function row(fields: Partial<SessionListRow>): SessionListRow {
  return {
    handle: HANDLE,
    displayName: "dev",
    state: "running",
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    ...fields,
  } as SessionListRow;
}

describe("sessionOfAgentKey", () => {
  it("names the handle's running session", () => {
    expect(sessionOfAgentKey(KEY, [row({ sessionId: "s-1" })])).toEqual({
      state: "running",
      handle: HANDLE,
      sessionId: "s-1",
    });
  });

  it("an idle or waiting agent is still running", () => {
    expect(sessionOfAgentKey(KEY, [row({ sessionId: "s-1", state: "idle" })]).state).toBe(
      "running",
    );
    expect(sessionOfAgentKey(KEY, [row({ sessionId: "s-1", state: "needs-you" })]).state).toBe(
      "running",
    );
  });

  it("an exited agent is exited", () => {
    expect(sessionOfAgentKey(KEY, [row({ sessionId: "s-1", state: "exited" })])).toEqual({
      state: "exited",
      handle: HANDLE,
    });
  });

  it("is unknown before the list is read, with no such agent, or with no session id", () => {
    expect(sessionOfAgentKey(KEY, null)).toEqual({ state: "unknown" });
    expect(sessionOfAgentKey(KEY, [row({ handle: "_worker/acme/core/other" })])).toEqual({
      state: "unknown",
    });
    expect(sessionOfAgentKey(KEY, [row({ sessionId: null })])).toEqual({ state: "unknown" });
  });

  it("another team's agent of the same name is not this one", () => {
    const rows = [row({ handle: "_worker/acme/ops/dev", sessionId: "s-ops" })];
    expect(sessionOfAgentKey(KEY, rows)).toEqual({ state: "unknown" });
  });

  it("an org with a slash resolves to its full handle", () => {
    expect(handleOfAgentKey("agent:acme/labs:core/dev")).toBe("_worker/acme/labs/core/dev");
  });

  it("a key of any other kind is unknown", () => {
    expect(handleOfAgentKey("tab_7F3e")).toBeNull();
    expect(sessionOfAgentKey("notes:scratch", [row({ sessionId: "s-1" })])).toEqual({
      state: "unknown",
    });
  });
});

describe("the key of a terminal's session", () => {
  it("is its agent's key, the handle's org keeping its slashes", () => {
    expect(agentKeyOfHandle(HANDLE)).toBe(KEY);
    expect(agentKeyOfHandle("_worker/acme/sub/core/dev")).toBe("agent:acme/sub:core/dev");
    expect(handleOfAgentKey(agentKeyOfHandle("_worker/acme/sub/core/dev")!)).toBe(
      "_worker/acme/sub/core/dev",
    );
  });

  it("is no agent's for a handle no agent has", () => {
    expect(agentKeyOfHandle("dev")).toBeNull();
    expect(agentKeyOfHandle("_worker/acme/dev")).toBeNull();
    expect(agentKeyOfHandle("_lead/acme/core/dev")).toBeNull();
  });

  it("is the session id for a shell, or a session the list doesn't name", () => {
    const rows = [row({ sessionId: "s-1" }), row({ sessionId: "s-2", handle: "zsh" })];
    expect(terminalTileKeyOf("s-1", rows)).toBe(KEY);
    expect(terminalTileKeyOf("s-2", rows)).toBe("s-2");
    expect(terminalTileKeyOf("s-3", rows)).toBe("s-3");
    expect(terminalTileKeyOf("s-1", null)).toBe("s-1");
  });
});
