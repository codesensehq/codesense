// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { Workspace } from "@/shared/stores/viewer-store";
import type { SessionListRow } from "@/tauri/commands";

import { partyMember, partyReason, partyTarget } from "./party-member";

const ROOM = "story:431";

function row(over: Partial<SessionListRow>): SessionListRow {
  return {
    sessionId: "tab-lead",
    handle: "_worker/acme/delivery/story-431",
    displayName: "story lead",
    state: "idle",
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    story: "431",
    chatWorkspaceId: ROOM,
    ...over,
  } as SessionListRow;
}

const ws = (over: Partial<Workspace>): Workspace =>
  ({
    id: "w1",
    kind: "story",
    cwd: "/wt/431",
    status: "ready",
    storyId: "431",
    ...over,
  }) as Workspace;

describe("partyMember", () => {
  it("prefers the live story lead, whatever room it is bound to", () => {
    const rows = [row({}), row({ sessionId: "tab-dev", handle: "dev", launchedBy: "tab-lead" })];
    expect(partyMember("431", rows)).toEqual({
      handle: "_worker/acme/delivery/story-431",
      sessionId: "tab-lead",
    });
    // A lead bound elsewhere (adopted into a named workspace) still puts the button up; the
    // room is the workspace's, never read from the member.
    expect(partyMember("431", [row({ chatWorkspaceId: "ws:bug-hunt" }), rows[1]])?.sessionId).toBe(
      "tab-lead",
    );
  });

  it("falls back to another live member with a room", () => {
    const rows = [
      row({ chatWorkspaceId: null }),
      row({ sessionId: "tab-dev", handle: "dev", launchedBy: "tab-lead" }),
    ];
    expect(partyMember("431", rows)?.sessionId).toBe("tab-dev");
  });

  it("is null without a live member holding a room", () => {
    expect(partyMember("431", [row({ chatWorkspaceId: null })])).toBeNull();
    expect(partyMember("431", [row({ state: "exited" })])).toBeNull();
    expect(partyMember("431", [row({ story: "418" })])).toBeNull();
    expect(partyMember("431", null)).toBeNull();
  });

  it("finds a named workspace's member by its room, not by a story", () => {
    const rows = [
      row({}),
      row({
        sessionId: "tab-pip",
        handle: "pip",
        story: undefined,
        chatWorkspaceId: "ws:bug-hunt",
      }),
    ];
    expect(partyMember("ws:bug-hunt", rows)).toEqual({ handle: "pip", sessionId: "tab-pip" });
    expect(partyMember("ws:other", rows)).toBeNull();
  });

  it("finds a folder or context worktree workspace's member by its room", () => {
    // A story seat whose tab sits in the folder: its room is the folder's, not its story's.
    const rows = [row({ chatWorkspaceId: "generic:/wt/one" })];
    expect(partyMember("generic:/wt/one", rows)).toEqual({
      handle: "_worker/acme/delivery/story-431",
      sessionId: "tab-lead",
    });
    expect(partyMember("generic:/wt/two", rows)).toBeNull();
    expect(
      partyMember("generic:/wt/one", [
        row({ chatWorkspaceId: "generic:/wt/one", state: "exited" }),
      ]),
    ).toBeNull();
  });
});

describe("partyTarget", () => {
  it("opens the story room's Party tab once a live agent on the story holds a room", () => {
    expect(partyTarget(ws({}), [row({})])).toEqual({ kind: "open", key: "party:story:431" });
  });

  it("has no member while no live agent has joined", () => {
    expect(partyTarget(ws({}), [])).toEqual({ kind: "no-member" });
    expect(partyTarget(ws({}), [row({ state: "exited" })])).toEqual({ kind: "no-member" });
  });

  it("is loading, with the room's key, before the sessions load", () => {
    expect(partyTarget(ws({}), null)).toEqual({ kind: "loading", key: "party:story:431" });
  });

  it("has no room in the root workspace", () => {
    expect(partyTarget(ws({ kind: "root", storyId: undefined }), [row({})])).toEqual({
      kind: "no-room",
    });
    expect(partyTarget(ws({ kind: "root", storyId: undefined }), null)).toEqual({
      kind: "no-room",
    });
  });

  it("finds a named workspace's member by its room", () => {
    const named = ws({ id: "ws:bug-hunt", kind: "named", storyId: undefined });
    const pip = row({
      sessionId: "tab-pip",
      handle: "pip",
      story: undefined,
      chatWorkspaceId: "ws:bug-hunt",
    });
    expect(partyTarget(named, [pip])).toEqual({ kind: "open", key: "party:ws:bug-hunt" });
    expect(partyTarget(named, [row({})])).toEqual({ kind: "no-member" });
  });

  it("says why in one sentence each, and nothing when it opens", () => {
    expect(partyReason({ kind: "no-member" })).toBe(
      "No agent has joined this workspace’s party chat yet.",
    );
    expect(partyReason({ kind: "no-room" })).toBe("This workspace has no party chat.");
    expect(partyReason({ kind: "open" })).toBeNull();
    expect(partyReason({ kind: "loading" })).toBeNull();
  });
});
