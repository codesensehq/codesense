// SPDX-License-Identifier: MIT
/**
 * A tile body's side of a move (`hand-off-tile.ts`) through `createHandOff`: the source flushes
 * the frames the body hosts, lets the body go through the owner gate, takes it back on an abort,
 * and on commit forgets its view of a terminal tile's session, never ending it.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  flush: vi.fn(),
  attaching: new Set<string>(),
  sessions: [] as unknown[],
  detach: vi.fn(),
}));
vi.mock("@/features/dashboard/lib/frame-lifecycle", () => ({ flushFramesWhere: io.flush }));
vi.mock("@/shared/terminal/terminal-manager", () => ({
  terminalManager: { attaching: (session: string) => io.attaching.has(session) },
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", () => ({
  useInboxSessionsStore: { getState: () => ({ sessions: io.sessions }) },
}));
vi.mock("@/tauri/commands", () => ({
  terminalDetachView: io.detach,
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
}));

import type { LiveFrame } from "@/features/dashboard/lib/frame-lifecycle";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { TileHostHandle } from "@/shared/tiling/tile-host";

import { createHandOff, type HandOffSide } from "./hand-off";
import { tileHandOffSide } from "./hand-off-tile";
import type { ItemKey } from "./item-key";
import { resetTileOwnersForTests, TILE_OWNER_GATE, useTileHostRef } from "./tile-body-owner";
import type { AckOutcome, HandOffAck, MoveOrigin } from "./window-slice";

const TEAM = "acme:docs";
const DASHBOARD = "dashboard:team:acme:docs/board";
const PLAN = "doc:acme:docs/pages/plan.md";
const PLAN_PATH = "/home/me/work/acme/docs/content/pages/plan.md";
const SHELL = "tab-7";
const AGENT = "agent:acme:docs/ada";

const tile = (id: string): ItemKey => ({ kind: "tile", team: TEAM, id });

/** One tile host in this window, with `mounted` bodies, `shown` of them on screen, and one
 *  frame per mounted body. */
function host(mounted: string[], shown: string[] = []) {
  const frames = new Map(mounted.map((k) => [k, document.createElement("iframe")]));
  const handle: TileHostHandle = {
    subscribeTileRect: () => () => {},
    getTileRect: () => null,
    isBodyVisible: (k) => shown.includes(k),
    framesOf: (k) => (frames.has(k) ? [frames.get(k)!] : []),
    hasBody: (k) => frames.has(k),
  };
  const { result, unmount } = renderHook(() => useTileHostRef());
  result.current(handle);
  return { frames, unmount: () => (result.current(null), unmount()) };
}

/** A hand-off whose acks resolve with `outcome`. */
function handOff(outcome: AckOutcome = "committed") {
  const acks: HandOffAck[] = [];
  const ack = vi.fn(async (a: HandOffAck) => (acks.push(a), outcome));
  const notTabs: HandOffSide<void> = {
    letGo: () => {
      throw new Error("a tile key never reaches the tab side");
    },
    takeBack: () => {},
  };
  return { acks, handOff: createHandOff(notTabs, ack, tileHandOffSide()) };
}

const request = (id: string, origin: MoveOrigin = "push", moveId = "m1") => ({
  key: tile(id),
  moveId,
  budgetMs: 300,
  origin,
});

/** A flush the test ends. */
function holdFlush() {
  let end!: () => void;
  io.flush.mockImplementationOnce(() => new Promise<void>((r) => (end = r)));
  return () => end();
}

let mounted: { unmount(): void } | null = null;

beforeEach(() => {
  io.flush.mockResolvedValue(undefined);
  io.detach.mockResolvedValue(undefined);
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [{ name: "docs" }] }] as never,
  });
});
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.clearAllMocks();
  io.attaching.clear();
  io.sessions = [];
  resetTileOwnersForTests();
  useViewerStore.setState({ editingDirtyPaths: {} });
});

describe("a frame tile moving out", () => {
  it("flushes the frames its body hosts, then lets the body go", async () => {
    const h = host([DASHBOARD, PLAN]);
    mounted = h;
    const { acks, handOff: source } = handOff();
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);

    await source.onHandOff(request(DASHBOARD));

    const select = io.flush.mock.calls[0]![0] as (f: LiveFrame) => boolean;
    expect(select({ element: h.frames.get(DASHBOARD) } as LiveFrame)).toBe(true);
    expect(select({ element: h.frames.get(PLAN) } as LiveFrame)).toBe(false);
    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(false);
    expect(TILE_OWNER_GATE.owns(PLAN)).toBe(true);
    expect(io.detach).not.toHaveBeenCalled();
  });

  it("acks dirty and keeps the body when an edit starts during the flush", async () => {
    mounted = host([PLAN]);
    const { acks, handOff: source } = handOff();
    const end = holdFlush();
    const moving = source.onHandOff(request(PLAN));
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: [PLAN_PATH] } });
    end();
    await moving;

    expect(acks).toEqual([{ moveId: "m1", ok: false, reason: "dirty" }]);
    expect(TILE_OWNER_GATE.owns(PLAN)).toBe(true);
  });

  it("refuses dirty before any flush for a file tile already edited", async () => {
    mounted = host([PLAN]);
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: [PLAN_PATH] } });
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(PLAN));

    expect(io.flush).not.toHaveBeenCalled();
    expect(acks).toEqual([{ moveId: "m1", ok: false, reason: "dirty" }]);
  });

  it("keeps the body mounted when the move aborts during the flush, and sends no ack", async () => {
    mounted = host([DASHBOARD]);
    const { acks, handOff: source } = handOff();
    const end = holdFlush();
    const moving = source.onHandOff(request(DASHBOARD));
    source.onAborted({ key: tile(DASHBOARD), moveId: "m1", reason: "timeout" });
    end();
    await moving;

    expect(acks).toEqual([]);
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);
  });

  it("mounts the body again, once, when the move aborts after the let-go", async () => {
    mounted = host([DASHBOARD]);
    const { handOff: source } = handOff("aborted");
    const told = vi.fn();
    const off = TILE_OWNER_GATE.subscribe(told);
    await source.onHandOff(request(DASHBOARD));
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(false);

    source.onAborted({ key: tile(DASHBOARD), moveId: "m1", reason: "no_ack" });
    source.onAborted({ key: tile(DASHBOARD), moveId: "m1", reason: "no_ack" });

    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);
    expect(told.mock.calls).toEqual([[[DASHBOARD]], [[DASHBOARD]]]);
    off();
  });

  it.each(["bring", "claim"] as const)(
    "mounts the body again when a %s's ack does not commit, with no abort to hear",
    async (origin) => {
      mounted = host([DASHBOARD]);
      const { acks, handOff: source } = handOff("ignored");

      await source.onHandOff(request(DASHBOARD, origin));

      expect(acks).toEqual([{ moveId: "m1", ok: true }]);
      expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);
    },
  );

  it("mounts the body again when the ack cannot be sent", async () => {
    mounted = host([DASHBOARD]);
    const ack = vi.fn().mockRejectedValue(new Error("gone"));
    const source = createHandOff({ letGo: () => true, takeBack: () => {} }, ack, tileHandOffSide());

    await source.onHandOff(request(DASHBOARD));

    expect(ack).toHaveBeenCalledWith({ moveId: "m1", ok: true });
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);
  });

  it("acks ok at once with no flush for a body this window never mounted", async () => {
    mounted = host([]);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(DASHBOARD));

    expect(io.flush).not.toHaveBeenCalled();
    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
  });

  it("answers a claim visible for a body on screen and lets nothing go", async () => {
    mounted = host([DASHBOARD], [DASHBOARD]);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(DASHBOARD, "claim"));

    expect(acks).toEqual([{ moveId: "m1", ok: false, reason: "visible" }]);
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);
    expect(io.flush).not.toHaveBeenCalled();
  });

  it("lets a body on screen go when it is pushed or brought, not claimed", async () => {
    mounted = host([DASHBOARD], [DASHBOARD]);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(DASHBOARD, "bring"));

    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
  });

  it("lets a body on screen go when it is pushed", async () => {
    mounted = host([DASHBOARD], [DASHBOARD]);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(DASHBOARD, "push"));

    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
  });

  it("hands a claimed body off when it is mounted and not on screen", async () => {
    mounted = host([DASHBOARD], []);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(DASHBOARD, "claim"));

    expect(io.flush).toHaveBeenCalledTimes(1);
    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(false);
  });

  it("answers a claim visible when the body turns visible during the flush, and lets nothing go", async () => {
    const shown: string[] = [];
    mounted = host([DASHBOARD], shown);
    const { acks, handOff: source } = handOff();
    const end = holdFlush();

    const done = source.onHandOff(request(DASHBOARD, "claim"));
    shown.push(DASHBOARD);
    end();
    await done;

    expect(acks).toEqual([{ moveId: "m1", ok: false, reason: "visible" }]);
    expect(TILE_OWNER_GATE.owns(DASHBOARD)).toBe(true);
  });
});

describe("a terminal tile moving out", () => {
  it("acks dirty while its terminal is still attaching", async () => {
    mounted = host([SHELL]);
    io.attaching.add(SHELL);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(SHELL));

    expect(acks).toEqual([{ moveId: "m1", ok: false, reason: "dirty" }]);
    expect(TILE_OWNER_GATE.owns(SHELL)).toBe(true);
  });

  it("forgets this window's view of a shell tile's session on commit, and ends nothing", async () => {
    mounted = host([SHELL]);
    const { acks, handOff: source } = handOff();

    await source.onHandOff(request(SHELL));

    expect(acks).toEqual([{ moveId: "m1", ok: true }]);
    expect(io.detach.mock.calls).toEqual([[SHELL]]);
  });

  it("forgets the view of an agent tile's running session", async () => {
    mounted = host([AGENT]);
    io.sessions = [{ handle: "_worker/acme/docs/ada", state: "running", sessionId: "s-ada" }];
    const { handOff: source } = handOff();

    await source.onHandOff(request(AGENT));

    expect(io.detach.mock.calls).toEqual([["s-ada"]]);
  });

  it("detaches nothing when the move does not commit", async () => {
    mounted = host([SHELL]);
    const { handOff: source } = handOff("aborted");

    await source.onHandOff(request(SHELL));

    expect(io.detach).not.toHaveBeenCalled();
  });
});
