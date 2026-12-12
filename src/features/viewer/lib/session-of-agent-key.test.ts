// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";

import type { SessionListRow } from "@/tauri/commands";

import {
  agentKeyOfHandle,
  handleOfAgentKey,
  liveKeyOfAgentKey,
  liveSessionsOfAgentKey,
  noteSentTo,
  resetSentTo,
  sessionOfAgentKey,
  shownHandleOfAgentKey,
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

describe("a role across a handoff", () => {
  const B = "_worker/acme/core/dev-2";
  const a = (f: Partial<SessionListRow> = {}) =>
    row({ sessionId: "s-a", state: "exited", agent: "ag-1", ...f });
  const b = (f: Partial<SessionListRow> = {}) =>
    row({ handle: B, sessionId: "s-b", agent: "ag-1", launchedBy: HANDLE, ...f });

  it("the key follows an exited session to the successor it launched", () => {
    expect(sessionOfAgentKey(KEY, [a(), b()])).toEqual({
      state: "running",
      handle: B,
      sessionId: "s-b",
    });
    expect(shownHandleOfAgentKey(KEY, [a(), b()])).toBe(B);
  });

  it("follows a chain of handoffs", () => {
    const c = row({
      handle: "_worker/acme/core/dev-3",
      sessionId: "s-c",
      agent: "ag-1",
      launchedBy: B,
    });
    expect(sessionOfAgentKey(KEY, [a(), b({ state: "exited" }), c])).toMatchObject({
      sessionId: "s-c",
    });
  });

  it("a launcher that still runs has a sibling, not a successor", () => {
    expect(sessionOfAgentKey(KEY, [a({ state: "running" }), b()])).toMatchObject({
      sessionId: "s-a",
    });
  });

  it("a session of another saved agent, or a hand-started one, is no successor", () => {
    expect(sessionOfAgentKey(KEY, [a(), b({ agent: "ag-2" })]).state).toBe("exited");
    expect(sessionOfAgentKey(KEY, [a({ agent: undefined }), b({ agent: undefined })]).state).toBe(
      "exited",
    );
  });

  it("with no successor, or only an exited one, the tile stays as today", () => {
    expect(sessionOfAgentKey(KEY, [a()])).toEqual({ state: "exited", handle: HANDLE });
    expect(sessionOfAgentKey(KEY, [a(), b({ state: "exited" })])).toEqual({
      state: "exited",
      handle: HANDLE,
    });
  });

  it("the successor's terminal takes the role's key", () => {
    expect(terminalTileKeyOf("s-b", [a(), b()])).toBe(KEY);
  });
});

describe("a key no session has had points at its agent's live session", () => {
  const LEAD = "agent:acme:core/lead";
  const DATED = "_worker/acme/core/lead-20261209-0522";
  const dated = (fields: Partial<SessionListRow> = {}) =>
    row({ handle: DATED, sessionId: "pty-2000000000000000000-b", ...fields });

  afterEach(() => resetSentTo());

  it("by its saved agent, under a dated worker handle", () => {
    const rows = [dated({ agent: "acme/core/lead" })];
    expect(sessionOfAgentKey(LEAD, rows)).toEqual({
      state: "running",
      handle: DATED,
      sessionId: "pty-2000000000000000000-b",
    });
    expect(liveKeyOfAgentKey(LEAD, rows)).toBe("agent:acme:core/lead-20261209-0522");
  });

  it("a row with an agent matches by it alone, never by its handle", () => {
    expect(sessionOfAgentKey(LEAD, [dated({ agent: "acme/core/other" })]).state).toBe("unknown");
  });

  it("a row with no agent matches a date or id suffix in the same org and team, never a word", () => {
    expect(sessionOfAgentKey(LEAD, [dated()]).state).toBe("running");
    const helper = row({ handle: "_worker/acme/core/lead-helper", sessionId: "s-h" });
    expect(sessionOfAgentKey(LEAD, [helper]).state).toBe("unknown");
    const otherTeam = row({ handle: "_worker/acme/web/lead-20261209", sessionId: "s-w" });
    expect(sessionOfAgentKey(LEAD, [otherTeam]).state).toBe("unknown");
    const id = row({ handle: "_worker/acme/core/lead-1a2b3c4d", sessionId: "s-i" });
    expect(sessionOfAgentKey(LEAD, [id]).state).toBe("running");
  });

  it("an exited session is not pointed at", () => {
    expect(sessionOfAgentKey(LEAD, [dated({ agent: "acme/core/lead", state: "exited" })])).toEqual({
      state: "unknown",
    });
  });

  it("of several, the one the person last sent to, else the newest", () => {
    const older = row({
      handle: "_worker/acme/core/lead-20261205-0645",
      sessionId: "pty-1000000000000000000-a",
      agent: "acme/core/lead",
    });
    const newer = dated({ agent: "acme/core/lead" });
    expect(liveSessionsOfAgentKey(LEAD, [older, newer]).map((r) => r.handle)).toEqual([
      DATED,
      older.handle,
    ]);
    noteSentTo(older.handle);
    expect(sessionOfAgentKey(LEAD, [newer, older])).toMatchObject({ handle: older.handle });
  });

  it("a key whose handle a session has keeps naming it, exited or not", () => {
    const exact = row({ handle: "_worker/acme/core/lead", sessionId: "s-x", state: "exited" });
    const rows = [exact, dated({ agent: "acme/core/lead" })];
    expect(sessionOfAgentKey(LEAD, rows)).toEqual({
      state: "exited",
      handle: "_worker/acme/core/lead",
    });
    expect(liveKeyOfAgentKey(LEAD, rows)).toBeNull();
    // Its agent's other live sessions are still listed for the tile's switcher, its own first.
    expect(liveSessionsOfAgentKey(LEAD, rows).map((r) => r.handle)).toEqual([DATED]);
  });

  it("a session with no agent key of its own is not listed", () => {
    const tab = row({ handle: "term-tab-1", sessionId: "s-t", agent: "acme/core/lead" });
    expect(liveSessionsOfAgentKey(LEAD, [tab])).toEqual([]);
  });
});
