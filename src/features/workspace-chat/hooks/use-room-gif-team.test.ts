// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxTeam, SessionListRow } from "@/tauri/commands";

const { sessions } = vi.hoisted(() => ({
  sessions: { current: null as SessionListRow[] | null },
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", () => ({
  useInboxSessions: () => sessions.current,
}));

import { useViewerStore } from "@/shared/stores/viewer-store";
import { NO_TEAM_SENTINEL } from "@/shared/lib/team-key";
import { useRoomLabel } from "@/features/inbox/components/group-chat";
import { roomGifTeam, useRoomGifTeam } from "./use-room-gif-team";

const ROOM = "story:ABC-1";
const A: InboxTeam = { org: "acme", team: "core" };
const B: InboxTeam = { org: "beta", team: "web" };
const row = (team: InboxTeam | null, extra: Partial<SessionListRow> = {}) =>
  ({
    handle: `h${Math.random()}`,
    chatWorkspaceId: ROOM,
    state: "running",
    team,
    ...extra,
  }) as SessionListRow;

beforeEach(() => {
  sessions.current = null;
});

describe("roomGifTeam: the ladder", () => {
  it("rung 1: the prop, with no sessions", () => {
    expect(roomGifTeam(ROOM, A, "beta:web", null)).toEqual(A);
  });
  it("rung 1: the prop against agreeing sessions", () => {
    expect(roomGifTeam(ROOM, A, null, [row(A), row(A)])).toEqual(A);
  });
  it("rung 1: the prop with only null-team sessions", () => {
    expect(roomGifTeam(ROOM, A, null, [row(null)])).toEqual(A);
  });
  it("rung 1: the prop against a disagreeing session is none", () => {
    expect(roomGifTeam(ROOM, A, "acme:core", [row(A), row(B)])).toBeNull();
  });
  it("rung 2: agreeing sessions, ignoring null teams", () => {
    expect(roomGifTeam(ROOM, null, "beta:web", [row(A), row(null), row(A)])).toEqual(A);
  });
  it("rung 2: two sessions of different teams with no prop is none", () => {
    expect(roomGifTeam(ROOM, null, "acme:core", [row(A), row(B)])).toBeNull();
  });
  it("ignores an exited session and another room's session", () => {
    const sessionsHere = [
      row(B, { state: "exited" }),
      row(B, { chatWorkspaceId: "story:OTHER" }),
      row(A),
    ];
    expect(roomGifTeam(ROOM, null, null, sessionsHere)).toEqual(A);
    expect(roomGifTeam(ROOM, A, null, sessionsHere)).toEqual(A);
  });
  it("rung 3: the workspace key", () => {
    expect(roomGifTeam(ROOM, null, "acme:core", [row(null)])).toEqual(A);
  });
  it("rung 3: the no-team sentinel and a key with no team are none", () => {
    expect(roomGifTeam(ROOM, null, NO_TEAM_SENTINEL, null)).toBeNull();
    expect(roomGifTeam(ROOM, null, "acme:_none", null)).toBeNull();
  });
  it("rung 4: nothing is none", () => {
    expect(roomGifTeam(ROOM, null, null, [])).toBeNull();
  });
});

describe("useRoomLabel's teamKey", () => {
  const ws = (id: string, storyId?: string) => ({ id, storyId }) as never;
  it("is the one key holding the room, and null for none or several", () => {
    useViewerStore.setState({ workspaces: { "acme:core": [ws("w1", "ABC-1")] } });
    expect(renderHook(() => useRoomLabel(ROOM)).result.current.teamKey).toBe("acme:core");
    useViewerStore.setState({
      workspaces: { "acme:core": [ws("w1", "ABC-1")], "beta:web": [ws("w2", "ABC-1")] },
    });
    expect(renderHook(() => useRoomLabel(ROOM)).result.current.teamKey).toBeNull();
    useViewerStore.setState({ workspaces: {} });
    expect(renderHook(() => useRoomLabel(ROOM)).result.current.teamKey).toBeNull();
  });
});

describe("useRoomGifTeam", () => {
  it("recomputes when sessions arrive after the first render", () => {
    const hook = renderHook(({ key }) => useRoomGifTeam(ROOM, undefined, key, false), {
      initialProps: { key: null as string | null },
    });
    expect(hook.result.current).toBeNull();
    sessions.current = [row(A)];
    hook.rerender({ key: null });
    expect(hook.result.current).toEqual(A);
  });

  it("a second window: empty workspaces and agreeing sessions", () => {
    sessions.current = [row(B), row(B)];
    expect(renderHook(() => useRoomGifTeam(ROOM, undefined, null, false)).result.current).toEqual(
      B,
    );
  });

  it("holds its team while locked, then follows the room again", () => {
    sessions.current = [row(A)];
    const hook = renderHook(({ locked }) => useRoomGifTeam(ROOM, undefined, null, locked), {
      initialProps: { locked: true },
    });
    expect(hook.result.current).toEqual(A);
    sessions.current = [row(B)];
    hook.rerender({ locked: true });
    expect(hook.result.current).toEqual(A);
    act(() => hook.rerender({ locked: false }));
    expect(hook.result.current).toEqual(B);
  });

  it("holds no 'none': locked with no team yet, it follows the room as data arrives", () => {
    const hook = renderHook(({ locked }) => useRoomGifTeam(ROOM, undefined, null, locked), {
      initialProps: { locked: true },
    });
    expect(hook.result.current).toBeNull();
    sessions.current = [row(A)];
    hook.rerender({ locked: true });
    expect(hook.result.current).toEqual(A);
    sessions.current = [row(B)];
    hook.rerender({ locked: true });
    expect(hook.result.current).toEqual(A);
  });

  it("never follows the viewer's active team", () => {
    // The hook has no input for it: with nothing from the room, there is no team.
    expect(
      renderHook(() => useRoomGifTeam(ROOM, undefined, null, false)).result.current,
    ).toBeNull();
  });
});
