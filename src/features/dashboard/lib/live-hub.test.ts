// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  LIVE_HIDDEN_THROTTLE_MS,
  LiveHub,
  MAX_UNHELD_VIEWS,
  liveHub,
  mergePage,
  orderedRows,
  SESSION_RECORD_EVENTS,
  paneViewKey,
  type HubDelta,
  type HubRow,
  type HubSnapshot,
} from "./live-hub";
import { webviewPerfCounts } from "@/shared/lib/webview-perf-counters";
import runReviewFixture from "../../../../tests/fixtures/run-review.json";
import configurationFixture from "./configuration-writer-trace.json";
import prefsFixture from "./prefs-writer-trace.json";
import patchTrace from "./delta-patch-trace.json";
const scopedRaceFrames = [
  ...runReviewFixture,
  ...prefsFixture.initial,
  ...prefsFixture.deltas
    .filter(({ event }) => event === "codesense:delta")
    .map(({ payload }) => payload),
  ...configurationFixture.initial,
  ...configurationFixture.deltas
    .filter(({ event }) => event === "codesense:delta")
    .map(({ payload }) => payload),
] as (HubSnapshot | HubDelta)[];

const { viewKey, pasteTarget } = vi.hoisted(() => {
  const off = vi.fn();
  return {
    viewKey: vi.fn(),
    pasteTarget: { off, subscribe: vi.fn((_listener: (canPaste: boolean) => void) => off) },
  };
});
vi.mock("@/shared/lib/send-to-terminal", () => ({ subscribePasteTarget: pasteTarget.subscribe }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  liveHubViewKey: viewKey,
}));
import type { SessionListRow } from "@/tauri/commands";

it("acknowledges folder retirement only after the backend releases its subscription", async () => {
  let release!: () => void;
  const backend = new Set<string>();
  const local = new LiveHub({
    read: async (topic, viewKey, _rev, options) => {
      backend.add(options!.subscriptionId);
      return { topic, viewKey, rev: 1, snapshot: [] };
    },
    unsubscribe: (id) =>
      new Promise<void>((done) => {
        release = () => {
          backend.delete(id);
          done();
        };
      }),
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async () => ({}),
  });
  const frame = local.attach("nav", "team:acme/backend", () => {}, true);
  const options = { viewKey: 'team:acme/backend|files:["team",null,null,null,"/content/one"]' };
  try {
    await frame.subscribe("files", undefined, options);
    let acknowledged = false;
    const retired = Promise.resolve(frame.unsubscribe("files", options)).then(() => {
      acknowledged = true;
    });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(acknowledged).toBe(false);
    release();
    await retired;
    await frame.subscribe("files", undefined, options);
    expect(backend.size).toBe(1);
  } finally {
    local.dispose();
  }
});

it("retires an in-flight folder read before acknowledging a collapse", async () => {
  let finish!: () => void;
  const backend = new Set<string>();
  const unsubscribe = vi.fn(async (id: string) => {
    backend.delete(id);
  });
  const local = new LiveHub({
    read: (topic, viewKey, _rev, options) =>
      new Promise((resolve) => {
        finish = () => {
          backend.add(options!.subscriptionId);
          resolve({ topic, viewKey, rev: 1, snapshot: [] });
        };
      }),
    unsubscribe,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async () => ({}),
  });
  const frame = local.attach("nav", "team:acme/backend", () => {}, true);
  const options = { viewKey: 'team:acme/backend|files:["team",null,null,null,"/content/one"]' };
  try {
    const initial = expect(frame.subscribe("files", undefined, options)).rejects.toThrow(
      "subscription retired",
    );
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const retired = frame.unsubscribe("files", options);
    await Promise.resolve();
    expect(unsubscribe).not.toHaveBeenCalled();
    finish();
    await initial;
    await retired;
    expect(backend.size).toBe(0);
  } finally {
    local.dispose();
  }
});

it("keeps a pending native subscription active when revealed before its first reply", async () => {
  let resolve!: (value: HubSnapshot) => void;
  const unsubscribe = vi.fn(async () => {});
  const nativeHub = new LiveHub({
    read: () =>
      new Promise((done) => {
        resolve = done;
      }),
    unsubscribe,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async () => ({}),
  });
  const frame = nativeHub.attach("run", "run-key", () => {}, true);
  const initial = frame.subscribe("runEvidence", undefined, { viewKey: "run-key" });
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  frame.visible(false);
  frame.visible(true);
  const resumed = frame.subscribe("runEvidence", undefined, { viewKey: "run-key" });
  resolve({ topic: "runEvidence", viewKey: "run-key", rev: 0, snapshot: [] });
  await Promise.all([initial, resumed]);
  await Promise.resolve();
  expect(unsubscribe).not.toHaveBeenCalled();
  frame.dispose();
  nativeHub.dispose();
});

it.each(["runEvidence", "runEndorsements", "profile", "workspaceConfig", "prefs"])(
  "catches up %s when a scoped delta is discarded while its initial reply is hidden",
  async (topic) => {
    const initialSnapshot = scopedRaceFrames.find(
      (frame) => frame.topic === topic && "snapshot" in frame,
    ) as HubSnapshot;
    const committed = scopedRaceFrames.find(
      (frame) =>
        frame.topic === topic &&
        frame.viewKey === initialSnapshot.viewKey &&
        frame.rev === initialSnapshot.rev + 1 &&
        "upserts" in frame,
    ) as HubDelta;
    const rows = new Map(initialSnapshot.snapshot.map((row) => [row.id, row]));
    committed.removes.forEach((id) => rows.delete(id));
    committed.upserts.forEach((row) => rows.set(row.id, row));
    const latest = { ...initialSnapshot, rev: committed.rev, snapshot: [...rows.values()] };
    let resolve!: (value: HubSnapshot) => void;
    const read = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<HubSnapshot>((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValue(latest);
    const events = new Map<string, (event: { payload: unknown }) => void>();
    const unsubscribe = vi.fn(async () => {});
    const nativeHub = new LiveHub({
      read,
      unsubscribe,
      listen: async (name, handler) => {
        events.set(name, handler);
        return () => {
          events.delete(name);
        };
      },
      readUi: async () => ({}),
      writeUi: async () => ({}),
    });
    let observed: HubSnapshot | undefined;
    const frame = nativeHub.attach(
      "run",
      initialSnapshot.viewKey,
      (message) => {
        if (message.type === "codesense:resync") {
          void frame
            .subscribe(topic, undefined, { viewKey: initialSnapshot.viewKey })
            .then((value) => {
              observed = value;
            });
        }
      },
      true,
    );
    try {
      const initial = frame.subscribe(topic, undefined, { viewKey: initialSnapshot.viewKey });
      await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
      frame.visible(false);
      events.get("codesense:subscription-delta")!({
        payload: {
          subscriptionId: read.mock.calls[0][3].subscriptionId,
          baseRev: initialSnapshot.rev,
          delta: committed,
        },
      });
      expect(read).toHaveBeenCalledOnce();
      frame.visible(true);
      const resumed = frame.subscribe(topic, undefined, { viewKey: initialSnapshot.viewKey });
      resolve(initialSnapshot);
      const [, resumedReply] = await Promise.all([initial, resumed]);
      expect(resumedReply.rev).toBe(initialSnapshot.rev);
      await vi.waitFor(() => expect(observed?.rev).toBe(committed.rev));
      expect(observed?.snapshot).toEqual(latest.snapshot);
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1][2]).toBe(initialSnapshot.rev);
      expect(unsubscribe).not.toHaveBeenCalled();
    } finally {
      frame.dispose();
      nativeHub.dispose();
    }
  },
);

it("retires a native run subscription after a pending initial read finishes", async () => {
  let resolve!: (value: HubSnapshot) => void;
  const unsubscribe = vi.fn(async () => {});
  const nativeHub = new LiveHub({
    read: () =>
      new Promise((done) => {
        resolve = done;
      }),
    unsubscribe,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async () => ({}),
  });
  const frame = nativeHub.attach("run", "run-key", () => {}, true);
  const initial = frame.subscribe("runEvidence", undefined, { viewKey: "run-key" }).catch(() => {});
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  frame.dispose();
  expect(unsubscribe).not.toHaveBeenCalled();
  resolve({ topic: "runEvidence", viewKey: "run-key", rev: 0, snapshot: [] });
  await initial;
  await vi.waitFor(() =>
    expect(unsubscribe).toHaveBeenCalledWith(expect.stringContaining("runEvidence")),
  );
  nativeHub.dispose();
});

let read: ReturnType<typeof vi.fn<() => Promise<HubSnapshot>>>;
let hub: LiveHub;
let events: Map<string, (event: { payload: unknown }) => void>;
const snapshot = (rev = 0): HubSnapshot => ({
  topic: "sessions",
  viewKey: "all",
  rev,
  snapshot: [{ id: "a", handle: "a", displayName: "A" }],
});
beforeEach(() => {
  vi.useFakeTimers();
  read = vi.fn(async () => snapshot());
  events = new Map();
  hub = new LiveHub({
    read,
    listen: vi.fn(async (event, cb) => {
      events.set(event, cb);
      return () => {
        events.delete(event);
      };
    }),
    readUi: async () => ({}),
    writeUi: async (_k, p) => p,
  });
});
afterEach(() => {
  hub.dispose();
  vi.useRealTimers();
});
it("tags a scoped read with its frame's id", async () => {
  hub.dispose();
  const read = vi.fn(async (..._args: unknown[]) => ({
    topic: "machineStats",
    viewKey: "all",
    rev: 1,
    snapshot: [{ id: "local" }],
  }));
  hub = new LiveHub({
    read,
    unsubscribe: async () => {},
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("frame-7", "all", vi.fn(), true, true);
  await frame.subscribe("machineStats");
  expect(read.mock.calls[0][3]).toEqual(
    expect.objectContaining({ subscriptionId: expect.any(String), frameId: "frame-7" }),
  );
  frame.dispose();
});
it("keeps delivering when the shared UI state watcher cannot start", async () => {
  hub.dispose();
  events = new Map();
  hub = new LiveHub({
    read,
    listen: async (event, cb) => {
      events.set(event, cb);
      return () => {};
    },
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
    watchUi: async () => {
      throw new Error("watch failed");
    },
  });
  const post = vi.fn();
  const frame = hub.attach("a", "all", post, true);
  await expect(frame.subscribe("sessions")).resolves.toMatchObject({ rev: 0 });
  events.get("codesense:delta")!({
    payload: { topic: "sessions", viewKey: "all", rev: 1, upserts: [{ id: "b" }], removes: [] },
  });
  await vi.advanceTimersByTimeAsync(50);
  expect(post.mock.calls.some(([m]) => m.type === "codesense:delta" && m.rev === 1)).toBe(true);
  frame.dispose();
});
it("releases machineStats when hidden or disposed and catches up on show", async () => {
  hub.dispose();
  const unsubscribe = vi.fn(async () => {});
  const readStats = vi.fn(async () => ({
    topic: "machineStats",
    viewKey: "all",
    rev: 1,
    snapshot: [{ id: "local", load1: 3.04 }],
  }));
  hub = new LiveHub({
    read: readStats,
    unsubscribe,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("machines", "all", vi.fn(), true, true);
  await frame.subscribe("machineStats");
  expect(readStats.mock.calls[0]).toEqual(
    expect.arrayContaining([expect.objectContaining({ subscriptionId: expect.any(String) })]),
  );
  frame.visible(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
  frame.visible(true);
  await frame.subscribe("machineStats");
  expect(readStats).toHaveBeenCalledTimes(2);
  frame.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

it("retires a prepared definition view when its frame switches teams during a read", async () => {
  let finish!: (value: HubSnapshot) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const post = vi.fn();
  const frame = hub.attach("definition-team-switch", "team:acme/a", post, true);
  const pending = frame.subscribe("agentDefinitions", undefined, {
    viewKey: "agentDefinitions:1:frame:a",
  });
  const rejected = expect(pending).rejects.toThrow(/scope changed|retired/);
  await vi.advanceTimersByTimeAsync(1);
  frame.rekey("team:acme/b");
  finish({
    topic: "agentDefinitions",
    viewKey: "agentDefinitions:1:frame:a",
    rev: 1,
    snapshot: [{ id: "private-old-scope" }],
  });
  await rejected;
  expect(
    post.mock.calls.some(([message]) =>
      message.snapshot?.some((r: { id: string }) => r.id === "private-old-scope"),
    ),
  ).toBe(false);
});

it("marks hidden definition consumers stale once and catches up from the real revision", async () => {
  const viewKey = "agentDefinitions:1:frame:a";
  const initial = {
    topic: "agentDefinitions",
    viewKey,
    rev: 1,
    snapshot: [{ id: "definition:a", name: "Before" }],
  };
  read.mockResolvedValue(initial);
  const post = vi.fn();
  const frame = hub.attach("hidden-definitions", "team:acme/a", post, true);
  await frame.subscribe("agentDefinitions", undefined, { viewKey });
  frame.visible(false);
  for (const rev of [2, 3])
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId: "hidden-definitions:" + JSON.stringify(["agentDefinitions", viewKey]),
        baseRev: rev - 1,
        delta: {
          topic: "agentDefinitions",
          viewKey,
          rev,
          upserts: [{ id: "definition:a", name: "After" }],
          removes: [],
        },
      },
    });
  expect(read).toHaveBeenCalledTimes(1);
  expect(post.mock.calls.filter(([message]) => message.type === "codesense:stale")).toHaveLength(1);
  read.mockResolvedValue({ ...initial, rev: 3, snapshot: [{ id: "definition:a", name: "After" }] });
  frame.visible(true);
  expect((await frame.subscribe("agentDefinitions", 1, { viewKey })).snapshot[0].name).toBe(
    "After",
  );
  expect(read.mock.calls.at(-1)).toEqual(["agentDefinitions", viewKey, 1, expect.any(Object)]);
});
it("shares one snapshot across mounted frames and applies payloads without reads", async () => {
  const posts = [vi.fn(), vi.fn(), vi.fn()];
  const frames = posts.map((p, i) => hub.attach(String(i), "all", p, true));
  await Promise.all(frames.map((f) => f.subscribe("sessions")));
  expect(read).toHaveBeenCalledTimes(1);
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 1,
    upserts: [{ id: "a", displayName: "B" }],
    removes: [],
  });
  await vi.advanceTimersByTimeAsync(50);
  expect(read).toHaveBeenCalledTimes(1);
  for (const p of posts)
    expect(p).toHaveBeenCalledWith(expect.objectContaining({ type: "codesense:delta" }));
});

it("waits for the delta listener before taking a snapshot and rechecks visibility", async () => {
  hub.dispose();
  let registered!: () => void;
  hub = new LiveHub({
    read,
    listen: (event, callback) =>
      event === "codesense:delta"
        ? new Promise((resolve) => {
            registered = () => {
              events.set(event, callback);
              resolve(() => {});
            };
          })
        : Promise.resolve(() => {}),
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("startup", "all", vi.fn(), true);
  const pending = frame.subscribe("sessions");
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  frame.visible(false);
  registered();
  await vi.advanceTimersByTimeAsync(1);
  expect(read).not.toHaveBeenCalled();
  frame.visible(true);
  await pending;
  expect(events.has("codesense:delta")).toBe(true);
  expect(read).toHaveBeenCalledOnce();
});
it("resyncs a gap", async () => {
  const post = vi.fn();
  const f = hub.attach("a", "all", post, true);
  await f.subscribe("sessions");
  hub.receive({ topic: "sessions", viewKey: "all", rev: 3, upserts: [], removes: [] });
  await vi.advanceTimersByTimeAsync(50);
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "codesense:resync" }));
});
it("folds a visible burst into one delta without resyncing", async () => {
  const post = vi.fn();
  const f = hub.attach("visible-burst", "all", post, true);
  await f.subscribe("sessions");
  hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [{ id: "b" }], removes: [] });
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 2,
    upserts: [{ id: "a" }],
    removes: ["b"],
  });
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 3,
    upserts: [{ id: "c" }],
    removes: ["a"],
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(post.mock.calls.map(([message]) => message.type)).toEqual(["codesense:delta"]);
  expect(post.mock.calls.at(-1)?.[0]).toMatchObject({
    type: "codesense:delta",
    baseRev: 0,
    rev: 3,
    upserts: [{ id: "c" }],
    removes: ["b", "a"],
  });
});
it("delivers a request echo on its own between folded runs", async () => {
  const post = vi.fn();
  const f = hub.attach("echo-break", "all", post, true);
  await f.subscribe("sessions");
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 1,
    upserts: [{ id: "a", v: 1 }],
    removes: [],
  });
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 2,
    upserts: [{ id: "a", v: 2 }],
    removes: [],
  });
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 3,
    upserts: [{ id: "a", v: 3 }],
    removes: [],
    requestId: "own-write",
  });
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 4,
    upserts: [{ id: "a", v: 4 }],
    removes: [],
  });
  hub.receive({
    topic: "sessions",
    viewKey: "all",
    rev: 5,
    upserts: [{ id: "a", v: 5 }],
    removes: [],
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(
    post.mock.calls
      .filter(([message]) => message.type === "codesense:delta")
      .map(([message]) => message),
  ).toEqual([
    expect.objectContaining({ baseRev: 0, rev: 2 }),
    expect.objectContaining({ requestId: "own-write", rev: 3 }),
    expect.objectContaining({ baseRev: 3, rev: 5 }),
  ]);
});
let burstPost = vi.fn();
const scopedBurst = async (
  deltas: Array<{
    rev: number;
    id: string;
    total?: number;
    cursor?: string | null;
    baseRev?: number;
  }>,
  topic = "agentList",
) => {
  const viewKey = "team:acme/a|status";
  read.mockResolvedValueOnce({
    topic,
    viewKey,
    rev: 0,
    total: 1,
    snapshot: [{ id: "a", order: 0 }],
  });
  const post = (burstPost = vi.fn());
  const frame = hub.attach("scoped-burst", "team:acme/a", post, true);
  await frame.subscribe(topic, undefined, { order: "status" });
  post.mockClear();
  const subscriptionId = "scoped-burst:" + JSON.stringify([topic, viewKey]);
  for (const { rev, id, total, cursor, baseRev } of deltas)
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId,
        baseRev: baseRev ?? rev - 1,
        delta: { topic, viewKey, rev, upserts: [{ id, order: rev }], removes: [], total, cursor },
      },
    });
  await vi.advanceTimersByTimeAsync(1);
  return post.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "codesense:delta");
};
it("folds a visible burst for an independent scoped view", async () => {
  const deltas = await scopedBurst([
    { rev: 1, id: "a", total: 1 },
    { rev: 2, id: "b", total: 1 },
    { rev: 3, id: "c", total: 1 },
  ]);
  expect(deltas).toHaveLength(1);
  expect(deltas[0]).toMatchObject({ baseRev: 0, rev: 3, total: 1 });
});
it("splits a scoped burst at the delta whose total changes", async () => {
  const deltas = await scopedBurst([
    { rev: 1, id: "a", total: 1 },
    { rev: 2, id: "b", total: 1 },
    { rev: 3, id: "c", total: 2 },
    { rev: 4, id: "d", total: 2 },
  ]);
  expect(deltas).toEqual([
    expect.objectContaining({ baseRev: 0, rev: 2, total: 1 }),
    expect.objectContaining({ rev: 3, total: 2 }),
    expect.objectContaining({ rev: 4, total: 2 }),
  ]);
});
it("folds a scoped burst across a revision the host suppressed", async () => {
  const deltas = await scopedBurst([
    { rev: 1, id: "a", total: 1 },
    { rev: 3, id: "b", total: 1, baseRev: 1 },
    { rev: 4, id: "c", total: 1 },
  ]);
  expect(deltas).toHaveLength(1);
  expect(deltas[0]).toMatchObject({ baseRev: 0, rev: 4 });
  expect(burstPost.mock.calls.some(([m]) => m.type === "codesense:resync")).toBe(false);
});
it("keeps the envelope base on a lone delta that follows a suppressed revision", async () => {
  const deltas = await scopedBurst([{ rev: 3, id: "a", total: 1, baseRev: 0 }]);
  expect(deltas).toEqual([expect.objectContaining({ rev: 3, baseRev: 0 })]);
});
it("still resyncs a scoped burst whose base does not match the previous revision", async () => {
  const deltas = await scopedBurst([
    { rev: 1, id: "a", total: 1 },
    { rev: 4, id: "b", total: 1, baseRev: 2 },
  ]);
  expect(deltas).toEqual([]);
  expect(burstPost.mock.calls.some(([m]) => m.type === "codesense:resync")).toBe(true);
});
it("folds a scoped burst whose exhausted cursor stays null", async () => {
  const deltas = await scopedBurst(
    [
      { rev: 1, id: "a", total: 1, cursor: null },
      { rev: 2, id: "b", total: 1, cursor: null },
    ],
    "records",
  );
  expect(deltas).toHaveLength(1);
  expect(deltas[0]).toMatchObject({ baseRev: 0, rev: 2 });
});
it("keeps a scoped cursor change standalone", async () => {
  const deltas = await scopedBurst(
    [
      { rev: 1, id: "a", total: 1, cursor: "c0" },
      { rev: 2, id: "b", total: 1, cursor: "c1" },
      { rev: 3, id: "c", total: 1, cursor: "c1" },
    ],
    "records",
  );
  expect(deltas.map((d) => [d.rev, d.cursor])).toEqual([
    [1, "c0"],
    [2, "c1"],
    [3, "c1"],
  ]);
  expect(deltas.every((d) => d.baseRev === undefined)).toBe(true);
});
it("resyncs a native pane source view without losing a delta during its cached read", async () => {
  const source = (rev: number): HubSnapshot => ({
    topic: "paneSources",
    viewKey: "native",
    rev,
    snapshot: [{ id: "dashboard:team:acme:a/people", sourceRevision: rev }],
  });
  read.mockResolvedValueOnce(source(0));
  const frame = hub.attach("native-pane-source", "native", vi.fn(), true);
  await frame.subscribe("paneSources");
  let finish!: (value: HubSnapshot) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = hub.resync("paneSources", "native");
  await vi.advanceTimersByTimeAsync(1);
  events.get("codesense:delta")!({
    payload: {
      topic: "paneSources",
      viewKey: "native",
      rev: 2,
      upserts: [{ id: "dashboard:team:acme:a/people", sourceRevision: 2 }],
      removes: [],
    },
  });
  finish(source(1));
  expect((await pending).snapshot[0].sourceRevision).toBe(2);
  expect(read).toHaveBeenCalledTimes(2);
});
it("bounds pending work at 256", async () => {
  const post = vi.fn();
  const f = hub.attach("a", "all", post, true);
  await f.subscribe("sessions");
  for (let rev = 1; rev <= 257; rev++)
    hub.receive({
      topic: "sessions",
      viewKey: "all",
      rev,
      upserts: [{ id: "a", rev }],
      removes: [],
    });
  await vi.advanceTimersByTimeAsync(50);
  expect(post.mock.calls.filter(([p]) => p.type === "codesense:resync")).toHaveLength(1);
});
it("sends one stale marker and makes no reads for a hidden frame", async () => {
  const post = vi.fn();
  const f = hub.attach("a", "all", post, false);
  const pending = f.subscribe("sessions");
  hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [], removes: [] });
  hub.receive({ topic: "sessions", viewKey: "all", rev: 2, upserts: [], removes: [] });
  await vi.advanceTimersByTimeAsync(100);
  expect(read).not.toHaveBeenCalled();
  expect(post.mock.calls.filter(([p]) => p.type === "codesense:stale")).toHaveLength(1);
  f.visible(true);
  await pending;
  expect(read).toHaveBeenCalledTimes(1);
});

it("says since when a frame went stale, and stays stale once shown until it reads again", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 1, 14, 2));
  const post = vi.fn();
  const onStale = vi.fn();
  const f = hub.attach("since", "all", post, true, false, undefined, { onStale });
  await f.subscribe("sessions");
  f.visible(false);
  hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [], removes: [] });
  vi.setSystemTime(Date.UTC(2026, 11, 1, 14, 9));
  hub.receive({ topic: "sessions", viewKey: "all", rev: 2, upserts: [], removes: [] });
  const since = Date.UTC(2026, 11, 1, 14, 2);
  const marks = post.mock.calls.filter(([p]) => p.type === "codesense:stale");
  expect(marks).toEqual([[{ type: "codesense:stale", since }]]);
  expect(onStale.mock.calls).toEqual([[since]]);
  expect(hub.staleSinceOf("since")).toBe(since);
  // Shown: the hub asks it to read again, which is no data yet.
  f.visible(true);
  expect(post.mock.calls.filter(([p]) => p.type === "codesense:resync")).toHaveLength(1);
  expect(hub.staleSinceOf("since")).toBe(since);
  expect(onStale.mock.calls).toEqual([[since]]);
  // It reads its view again: current.
  await f.subscribe("sessions", 2);
  expect(hub.staleSinceOf("since")).toBeNull();
  expect(onStale.mock.calls).toEqual([[since], [null]]);
  expect(hub.staleSinceOf("no-such-frame")).toBeNull();
});

it("is current once shown when it drops, or rekeys away from, the view it was asked to read", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 1, 14, 2));
  const since = Date.UTC(2026, 11, 1, 14, 2);
  const goneStale = async (id: string) => {
    const f = hub.attach(id, "all", vi.fn(), true);
    await f.subscribe("sessions");
    f.visible(false);
    hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [], removes: [] });
    f.visible(true);
    expect(hub.staleSinceOf(id)).toBe(since);
    return f;
  };
  // It unsubscribes before reading again: nothing is left to read.
  await (await goneStale("dropped")).unsubscribe("sessions");
  expect(hub.staleSinceOf("dropped")).toBeNull();
  // It rekeys: the old key's view no longer counts, and reading the new key's makes it current.
  const rekeyed = await goneStale("rekeyed");
  rekeyed.rekey("other");
  expect(hub.staleSinceOf("rekeyed")).toBe(since);
  read.mockResolvedValueOnce({ ...snapshot(), viewKey: "other" });
  await rekeyed.subscribe("sessions", 0);
  expect(hub.staleSinceOf("rekeyed")).toBeNull();
});

it("never calls a frame that subscribes to nothing stale", () => {
  const post = vi.fn();
  const onStale = vi.fn();
  const f = hub.attach("static", "all", post, false, false, undefined, { onStale });
  f.rekey("other");
  expect(post.mock.calls.filter(([p]) => p.type === "codesense:stale")).toHaveLength(1);
  f.visible(true);
  expect(onStale).not.toHaveBeenCalled();
  expect(hub.staleSinceOf("static")).toBeNull();
});

it("replays all affected context scopes after hidden changes in different orgs", async () => {
  const post = vi.fn();
  const frame = hub.attach("context", "team:a/design", post, false);
  events.get("context-index-changed")!({
    payload: { orgs: ["a"], allOrgs: false, truncated: false },
  });
  events.get("context-index-changed")!({
    payload: { orgs: ["b"], allOrgs: false, truncated: false },
  });
  expect(post.mock.calls.map(([message]) => message.type)).toEqual(["codesense:stale"]);
  expect(read).not.toHaveBeenCalled();
  frame.visible(true);
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: "codesense:context-changed", allOrgs: true }),
  );
  expect(
    post.mock.calls.filter(([message]) => message.type === "codesense:context-changed"),
  ).toHaveLength(1);
});
/** The project modules `entry` loads through static value imports and re-exports
 *  (type-only imports and dynamic `import()` are not followed), repo-relative. */
function staticImportClosure(entry: string): Set<string> {
  const resolveModule = (from: string, specifier: string) => {
    const path = specifier.replace(/\?.*$/, "");
    const base = path.startsWith("@/")
      ? resolve("src", path.slice(2))
      : path.startsWith(".")
        ? resolve(dirname(from), path)
        : null;
    // A package import is outside the project's store graph.
    if (!base) return null;
    const source = [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")]
      .flatMap((stem) => [
        stem,
        `${stem}.ts`,
        `${stem}.tsx`,
        `${stem}/index.ts`,
        `${stem}/index.tsx`,
      ])
      .find((candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate));
    if (source) return source;
    // Assets load no modules; anything else unresolved would hide an edge, so it fails.
    if (/\.(json|css|html|svg|md)$/.test(base) && existsSync(base)) return null;
    throw new Error(`Cannot resolve ${specifier} from ${relative(process.cwd(), from)}`);
  };
  const seen = new Set<string>();
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    for (const node of source.statements) {
      let specifier: ts.Expression | undefined;
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const bindings = clause?.namedBindings;
        const typeOnly =
          !!clause &&
          (clause.isTypeOnly ||
            (!clause.name &&
              !!bindings &&
              ts.isNamedImports(bindings) &&
              bindings.elements.length > 0 &&
              bindings.elements.every((element) => element.isTypeOnly)));
        if (!typeOnly) specifier = node.moduleSpecifier;
      } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
        specifier = node.moduleSpecifier;
      }
      if (specifier && ts.isStringLiteral(specifier)) {
        const next = resolveModule(file, specifier.text);
        if (next) queue.push(next);
      }
    }
  }
  return new Set([...seen].map((file) => relative(process.cwd(), file)));
}

it("never statically reaches the stores or send-to-terminal: that closes an import cycle and breaks boot", () => {
  const closure = staticImportClosure("src/features/dashboard/lib/live-hub.ts");
  // The walker follows the alias and relative imports it should (a canary against a blind walk).
  expect(closure).toContain("src/features/dashboard/lib/live-hub.ts");
  expect(closure.size).toBeGreaterThan(5);
  expect(
    [...closure].filter(
      (file) =>
        file.startsWith("src/shared/stores/") || file === "src/shared/lib/send-to-terminal.ts",
    ),
  ).toEqual([]);
});

it("wires the paste-target subscription only after send-to-terminal loads lazily", async () => {
  vi.useRealTimers();
  pasteTarget.subscribe.mockClear();
  pasteTarget.off.mockClear();
  // The production hub's own dependency, not a stub.
  const { watchPasteTarget } = (
    liveHub as unknown as { deps: ConstructorParameters<typeof LiveHub>[0] }
  ).deps;
  const changed = vi.fn();
  let stop = watchPasteTarget!(changed);
  // A stop before the module loads leaves nothing subscribed.
  stop();
  await vi.dynamicImportSettled();
  expect(pasteTarget.subscribe).not.toHaveBeenCalled();

  stop = watchPasteTarget!(changed);
  expect(pasteTarget.subscribe).not.toHaveBeenCalled();
  await vi.dynamicImportSettled();
  expect(pasteTarget.subscribe).toHaveBeenCalledTimes(1);
  pasteTarget.subscribe.mock.calls[0][0](true);
  expect(changed).toHaveBeenCalledTimes(1);
  stop();
  expect(pasteTarget.off).toHaveBeenCalledTimes(1);
});
it("nudges every frame when the paste target changes and holds it for a hidden frame", async () => {
  hub.dispose();
  let changed!: () => void;
  const off = vi.fn();
  const local = new LiveHub({
    read,
    listen: vi.fn(async () => () => {}),
    readUi: async () => ({}),
    writeUi: async (_k, p) => p,
    watchPasteTarget: (cb) => {
      changed = cb;
      return off;
    },
  });
  const shown = vi.fn(),
    hidden = vi.fn();
  local.attach("shown", "all", shown, true);
  const frame = local.attach("hidden", "team:a/b", hidden, false);
  changed();
  changed();
  expect(shown.mock.calls.map(([m]) => m.type)).toEqual([
    "codesense:paste-target-changed",
    "codesense:paste-target-changed",
  ]);
  expect(hidden.mock.calls.map(([m]) => m.type)).not.toContain("codesense:paste-target-changed");
  // No hub data changed, so the hidden page is not told to resync.
  expect(hidden.mock.calls.map(([m]) => m.type)).not.toContain("codesense:stale");
  frame.visible(true);
  expect(hidden.mock.calls.filter(([m]) => m.type === "codesense:paste-target-changed")).toEqual([
    [{ type: "codesense:paste-target-changed" }],
  ]);
  local.dispose();
  await Promise.resolve();
  expect(off).toHaveBeenCalled();
});
it("uses firstPaint without duplicate rows", async () => {
  hub.seed(snapshot(4));
  const f = hub.attach("a", "all", vi.fn(), true);
  const first = await f.subscribe("sessions", 4);
  expect(first.snapshot).toHaveLength(1);
  expect(read).not.toHaveBeenCalled();
  hub.receive({ topic: "sessions", viewKey: "all", rev: 4, upserts: [{ id: "a" }], removes: [] });
  expect((await hub.snapshot("sessions", "all")).rev).toBe(4);
});
it("shares UI writes with native and frames and echoes requestId", async () => {
  const post = vi.fn();
  const f = hub.attach("a", "all", post, true);
  await f.subscribe("ui:right");
  const nativeWrite = hub.writeUi("ui:right", "all", { selected: "a" }, "native-write");
  await vi.advanceTimersByTimeAsync(51);
  await nativeWrite;
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: "codesense:delta", requestId: "native-write" }),
  );
  const frameWrite = f.writeUi("ui:right", { selected: "b" }, "frame-write");
  await vi.advanceTimersByTimeAsync(51);
  await frameWrite;
  expect((await hub.snapshot("ui:right", "all")).snapshot[0]).toMatchObject({ selected: "b" });
});

it("echoes both request IDs for rapid native and page writes", async () => {
  const post = vi.fn();
  const frame = hub.attach("writer", "all", post, true);
  await frame.subscribe("ui:right");
  const one = hub.writeUi("ui:right", "all", { selected: "a" }, "one");
  const two = frame.writeUi("ui:right", { selected: "b" }, "two");
  await vi.advanceTimersByTimeAsync(102);
  await Promise.all([one, two]);
  expect(
    post.mock.calls.filter(([p]) => p.type === "codesense:delta").map(([p]) => p.requestId),
  ).toEqual(["one", "two"]);
});

it("keeps a single stable UI row when persisted state and patches contain id", async () => {
  hub.dispose();
  hub = new LiveHub({
    read,
    listen: async () => () => {},
    readUi: async () => ({ id: "saved" }),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("ui", "all", vi.fn(), true);
  expect((await frame.subscribe("ui:right")).snapshot).toEqual([{ id: "ui:right" }]);
  for (const id of ["first", "second"]) {
    const write = frame.writeUi("ui:right", { id, selected: id });
    await vi.advanceTimersByTimeAsync(51);
    await write;
    expect((await hub.snapshot("ui:right", "all")).snapshot).toEqual([
      { id: "ui:right", selected: id },
    ]);
  }
});

it("native watchers use their topic deltas without reloading for legacy pings", async () => {
  const changed = vi.fn();
  const stop = hub.watch("sessions", "all", changed);
  await vi.advanceTimersByTimeAsync(1);
  expect(changed).toHaveBeenCalledOnce();
  events.get("agent-inbox-changed")!({ payload: null });
  expect(events.has("agents-changed")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(changed).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledOnce();
  events.get("codesense:delta")!({
    payload: {
      topic: "sessions",
      viewKey: "all",
      rev: 1,
      upserts: [{ id: "a", displayName: "B" }],
      removes: [],
    },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed.mock.calls[1][0].snapshot[0].displayName).toBe("B");
  expect(read).toHaveBeenCalledOnce();
  stop();
});

it("resolves shared view keys from the authenticated frame identity", async () => {
  viewKey.mockResolvedValue("team:org/team");
  const frame = { origin: "http://frame.localhost", token: "frame-token" };
  await expect(paneViewKey(frame)).resolves.toBe("team:org/team");
  expect(viewKey).toHaveBeenCalledWith(frame.origin, frame.token);
});

it("passes each frame's window and keeps resync reads bounded", async () => {
  read.mockResolvedValue({ ...snapshot(), topic: "inbox", viewKey: "team:a" });
  const frame = hub.attach("windowed", "team:a", vi.fn(), true);
  await frame.subscribe("inbox", undefined, { window: [10, 30] });
  expect(read).toHaveBeenCalledWith(
    "inbox",
    "team:a",
    undefined,
    expect.objectContaining({ window: [10, 30] }),
  );
});

it("applies a filtered revision jump without a read and resyncs only its window", async () => {
  read.mockResolvedValue({ ...snapshot(), topic: "inbox", viewKey: "team:a", total: 5000 });
  const post = vi.fn();
  const frame = hub.attach("windowed", "team:a", post, true);
  await frame.subscribe("inbox", undefined, { window: [10, 30] });
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "windowed:inbox",
      baseRev: 0,
      delta: {
        topic: "inbox",
        viewKey: "team:a",
        rev: 4,
        upserts: [{ id: "b" }],
        removes: ["a"],
        total: 5000,
      },
    },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect((await frame.subscribe("inbox")).snapshot).toEqual([{ id: "b" }]);
  expect(read).toHaveBeenCalledTimes(1);
  frame.visible(false);
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "windowed:inbox",
      baseRev: 4,
      delta: { topic: "inbox", viewKey: "team:a", rev: 5, upserts: [], removes: [] },
    },
  });
  expect(read).toHaveBeenCalledTimes(1);
  frame.visible(true);
  read.mockResolvedValue({ ...snapshot(5), topic: "inbox", viewKey: "team:a" });
  await frame.subscribe("inbox", 4);
  expect(read).toHaveBeenLastCalledWith(
    "inbox",
    "team:a",
    4,
    expect.objectContaining({ window: [10, 30] }),
  );
});

it("buffers a scoped delta until the pending snapshot arrives", async () => {
  let resolve!: (value: HubSnapshot) => void;
  read.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const frame = hub.attach("pending", "all", vi.fn(), true);
  const pending = frame.subscribe("inbox", undefined, { window: [0, 2] });
  await vi.advanceTimersByTimeAsync(0);
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "pending:inbox",
      baseRev: 0,
      delta: {
        topic: "inbox",
        viewKey: "all",
        rev: 1,
        upserts: [{ id: "new", messageId: 2 }],
        removes: ["old"],
        total: 2,
      },
    },
  });
  resolve({
    topic: "inbox",
    viewKey: "all",
    rev: 0,
    snapshot: [{ id: "old", messageId: 1 }],
    total: 2,
  });
  await pending;
  expect((await frame.subscribe("inbox")).snapshot).toEqual([{ id: "new", messageId: 2 }]);
  expect(read).toHaveBeenCalledTimes(1);
});

it("resumes a fresh window when its initial read completed while hidden", async () => {
  let resolve!: (value: HubSnapshot) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const frame = hub.attach("hide-read", "all", vi.fn(), true);
  const pending = frame.subscribe("inbox", undefined, { window: [0, 2] });
  await vi.advanceTimersByTimeAsync(0);
  frame.visible(false);
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "hide-read:inbox",
      baseRev: 0,
      delta: { topic: "inbox", viewKey: "all", rev: 1, upserts: [{ id: "new" }], removes: ["old"] },
    },
  });
  resolve({ topic: "inbox", viewKey: "all", rev: 0, snapshot: [{ id: "old" }] });
  await pending;
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ topic: "inbox", viewKey: "all", rev: 1, snapshot: [{ id: "new" }] });
  frame.visible(true);
  expect((await frame.subscribe("inbox", 0)).snapshot).toEqual([{ id: "new" }]);
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not subscribe an inbox frame closed while listeners are starting", async () => {
  hub.dispose();
  const unsubscribe = vi.fn(async () => {});
  const listeners: Array<() => void> = [];
  hub = new LiveHub({
    read,
    unsubscribe,
    listen: () => new Promise((resolve) => listeners.push(() => resolve(() => {}))),
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("closed", "all", vi.fn(), true);
  const pending = frame.subscribe("inbox");
  const rejected = expect(pending).rejects.toThrow("disposed");
  frame.dispose();
  listeners.forEach((resolve) => resolve());
  await rejected;
  expect(read).not.toHaveBeenCalled();
});

it("releases active inbox subscriptions when the hub is disposed", async () => {
  hub.dispose();
  const unsubscribe = vi.fn(async () => {});
  hub = new LiveHub({
    read: async () => ({ ...snapshot(), topic: "inbox" }),
    unsubscribe,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  await hub.attach("active", "all", vi.fn(), true).subscribe("inbox");
  hub.dispose();
  expect(unsubscribe).toHaveBeenCalledWith("active:inbox");
});

it("honors a window move while the initial inbox read is pending", async () => {
  hub.dispose();
  let resolve!: (value: HubSnapshot) => void;
  const move = vi.fn(async () => ({
    topic: "inbox",
    viewKey: "all",
    rev: 0,
    upserts: [{ id: "next" }],
    removes: ["first"],
    total: 100,
  }));
  hub = new LiveHub({
    read: () =>
      new Promise((done) => {
        resolve = done;
      }),
    window: move,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("scroll", "all", vi.fn(), true);
  const initial = frame.subscribe("inbox", undefined, { window: [0, 50] });
  await vi.advanceTimersByTimeAsync(0);
  const moved = frame.subscribe("inbox", undefined, { window: [50, 100] });
  await vi.advanceTimersByTimeAsync(0);
  resolve({ topic: "inbox", viewKey: "all", rev: 0, snapshot: [{ id: "first" }] });
  await initial;
  expect((await moved).snapshot).toEqual([{ id: "next" }]);
  expect(move).toHaveBeenCalledWith("scroll:inbox", [50, 100]);
});

it("drops queued deltas of the old window when the window moves", async () => {
  hub.dispose();
  const post = vi.fn();
  hub = new LiveHub({
    read: async () => ({
      topic: "inbox",
      viewKey: "all",
      rev: 0,
      snapshot: [{ id: "old" }],
      total: 3,
    }),
    window: async () => ({
      topic: "inbox",
      viewKey: "all",
      rev: 1,
      upserts: [{ id: "new" }],
      removes: ["old"],
      total: 3,
    }),
    listen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("scroll", "all", post, true);
  await frame.subscribe("inbox", undefined, { window: [0, 1] });
  const send = (rev: number, id: string) =>
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId: "scroll:inbox",
        baseRev: rev - 1,
        delta: { topic: "inbox", viewKey: "all", rev, upserts: [{ id }], removes: [] },
      },
    });
  send(1, "old");
  await frame.subscribe("inbox", undefined, { window: [1, 2] });
  send(2, "new");
  await vi.advanceTimersByTimeAsync(1);
  const upserts = post.mock.calls
    .filter(([message]) => message.type === "codesense:delta")
    .flatMap(([message]) => message.upserts.map((row: HubRow) => row.id));
  expect(upserts).toEqual(["new"]);
});

it("keeps a queued write echo as an empty delta when the window moves", async () => {
  hub.dispose();
  const post = vi.fn();
  hub = new LiveHub({
    read: async () => ({
      topic: "inbox",
      viewKey: "all",
      rev: 0,
      snapshot: [{ id: "old" }],
      total: 3,
    }),
    window: async () => ({
      topic: "inbox",
      viewKey: "all",
      rev: 1,
      upserts: [{ id: "new" }],
      removes: ["old"],
      total: 3,
    }),
    listen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("scroll", "all", post, true);
  await frame.subscribe("inbox", undefined, { window: [0, 1] });
  const send = (rev: number, id: string, requestId?: string) =>
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId: "scroll:inbox",
        baseRev: rev - 1,
        delta: {
          topic: "inbox",
          viewKey: "all",
          rev,
          upserts: [{ id }],
          removes: [],
          requestId,
        },
      },
    });
  send(1, "old", "own-write");
  await frame.subscribe("inbox", undefined, { window: [1, 2] });
  send(2, "new");
  await vi.advanceTimersByTimeAsync(1);
  const deltas = post.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "codesense:delta");
  expect(deltas).toEqual([
    expect.objectContaining({ rev: 1, requestId: "own-write", upserts: [], removes: [] }),
    expect.objectContaining({ rev: 2, upserts: [{ id: "new" }] }),
  ]);
});

it("merges an older page with rows updated live while the page was pending", async () => {
  hub.dispose();
  let resolve!: (value: HubSnapshot) => void;
  hub = new LiveHub({
    read: async () => ({
      topic: "inbox",
      viewKey: "all",
      rev: 0,
      snapshot: [{ id: "newest", messageId: 2 }],
      total: 2,
      cursor: "older",
    }),
    page: () =>
      new Promise((done) => {
        resolve = done;
      }),
    listen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const frame = hub.attach("paging", "all", vi.fn(), true);
  await frame.subscribe("inbox");
  const page = frame.page("inbox", "older");
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "paging:inbox",
      baseRev: 0,
      delta: {
        topic: "inbox",
        viewKey: "all",
        rev: 1,
        total: 3,
        upserts: [{ id: "older", messageId: 1, unread: false }],
        removes: [],
      },
    },
  });
  resolve({
    topic: "inbox",
    viewKey: "all",
    rev: 0,
    snapshot: [{ id: "older", messageId: 1, unread: true }],
    total: 2,
  });
  await page;
  const current = await frame.subscribe("inbox");
  expect(current).toMatchObject({ rev: 1, total: 3 });
  expect(current.snapshot).toEqual([
    { id: "newest", messageId: 2 },
    { id: "older", messageId: 1, unread: false },
  ]);
});

it("refetches the requested window after a buffered history resync", async () => {
  let resolve!: (value: HubSnapshot) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const post = vi.fn();
  const frame = hub.attach("hydrate", "all", post, true);
  const initial = frame.subscribe("inbox", undefined, { window: [10, 30] });
  await vi.advanceTimersByTimeAsync(0);
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "hydrate:inbox",
      baseRev: null,
      delta: { topic: "inbox", viewKey: "all", rev: 0, upserts: [], removes: [], total: 5000 },
    },
  });
  resolve({ topic: "inbox", viewKey: "all", rev: 0, snapshot: [] });
  await initial;
  expect(post).toHaveBeenCalledWith({ type: "codesense:resync", topic: "inbox", viewKey: "all" });
  read.mockResolvedValueOnce({
    topic: "inbox",
    viewKey: "all",
    rev: 1,
    snapshot: [{ id: "current" }],
  });
  expect((await frame.subscribe("inbox", 0)).snapshot).toEqual([{ id: "current" }]);
  expect(read).toHaveBeenLastCalledWith(
    "inbox",
    "all",
    0,
    expect.objectContaining({ window: [10, 30] }),
  );
});

it("shares joined session reads across frames until the owner changes", async () => {
  hub.dispose();
  const readSessions = vi.fn(async () => [{ handle: "a", unread: 2 }] as SessionListRow[]);
  hub = new LiveHub({
    read,
    readSessions,
    listen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
    readUi: async () => ({}),
    writeUi: async (_key, state) => state,
  });
  const rows = (await hub.snapshot("sessions", "all")).snapshot;
  for (let i = 0; i < 4; i++)
    expect(await hub.joinSessions(rows)).toEqual([{ handle: "a", unread: 2 }]);
  expect(readSessions).toHaveBeenCalledOnce();
  events.get("agent-inbox-changed")!({ payload: null });
  await hub.joinSessions(rows);
  expect(readSessions).toHaveBeenCalledTimes(2);
  hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [], removes: [] });
  await hub.joinSessions(rows);
  expect(readSessions).toHaveBeenCalledTimes(3);
});

it("follows agentList positions after an order-only delta", async () => {
  read.mockResolvedValue({
    topic: "agentList",
    viewKey: "all",
    rev: 0,
    snapshot: [
      { id: "lead", order: 0 },
      { id: "worker", order: 1 },
    ],
  });
  await hub.snapshot("agentList", "all");
  hub.receive({
    topic: "agentList",
    viewKey: "all",
    rev: 1,
    upserts: [{ id: "worker", order: -1 }],
    removes: [],
  });
  expect((await hub.snapshot("agentList", "all")).snapshot.map((row) => row.id)).toEqual([
    "worker",
    "lead",
  ]);
});

it("keeps the dock's view state under one key for every team, across a re-key and a hub restart", async () => {
  // Stands in for app-state.json, which the shared UI state is saved to.
  const saved = new Map<string, Record<string, unknown>>();
  const deps = {
    read: vi.fn(async (_topic: string, key: string) => ({ ...snapshot(), viewKey: key })),
    listen: vi.fn(async () => () => {}),
    readUi: async (key: string) => ({ ...saved.get(key) }),
    writeUi: async (key: string, patch: Record<string, unknown>) => {
      const next = { ...saved.get(key), ...patch };
      saved.set(key, next);
      return next;
    },
  };
  hub.dispose();
  hub = new LiveHub(deps);
  const post = vi.fn();
  // A team-safe dock frame: its data topics are team-scoped, its dock state is not.
  const frame = hub.attach("dock", "team:acme/a", post, true);
  await frame.subscribe("ui:dock");
  await frame.subscribe("sessions");
  const fold = "#manager-fold:acme:a|lead";
  const write = hub.writeUi("ui:dock", "all", { folds: { [fold]: true } });
  await vi.advanceTimersByTimeAsync(60);
  await write;
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: "codesense:delta", topic: "ui:dock", viewKey: "all" }),
  );
  // The frame's own write lands in the same key the built-in list reads.
  const own = frame.writeUi("ui:dock", { arrange: "manager" });
  await vi.advanceTimersByTimeAsync(60);
  await own;
  expect((await hub.snapshot("ui:dock", "all")).snapshot[0]).toMatchObject({
    arrange: "manager",
    folds: { [fold]: true },
  });
  // A re-bound grant moves the data topics and asks the page to resync each.
  post.mockClear();
  frame.rekey("team:acme/b");
  expect(post).toHaveBeenCalledWith({
    type: "codesense:resync",
    topic: "sessions",
    viewKey: "team:acme/b",
  });
  expect(post).toHaveBeenCalledWith({ type: "codesense:resync", topic: "ui:dock", viewKey: "all" });
  // A new hub (an app restart) reads the saved state back.
  hub.dispose();
  hub = new LiveHub(deps);
  expect((await hub.snapshot("ui:dock", "all")).snapshot[0]).toMatchObject({
    arrange: "manager",
    folds: { [fold]: true },
  });
});

it("rebinds a Status subscription independently of its old team's pending read", async () => {
  let finish!: (value: HubSnapshot) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  read.mockResolvedValueOnce({
    topic: "agentList",
    viewKey: "team:acme/b|status",
    rev: 0,
    snapshot: [{ id: "new-team", order: 0 }],
  });
  const post = vi.fn();
  const frame = hub.attach("switching", "team:acme/a", post, true);
  const initial = frame.subscribe("agentList", undefined, {
    order: "status",
  });
  await vi.advanceTimersByTimeAsync(0);
  frame.rekey("team:acme/b");
  const moved = frame.subscribe("agentList", undefined, {
    order: "status",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  finish({
    topic: "agentList",
    viewKey: "team:acme/a|status",
    rev: 0,
    snapshot: [{ id: "old-team", order: 0 }],
  });
  await initial;
  expect((await moved).snapshot).toEqual([{ id: "new-team", order: 0 }]);
  expect(
    (
      await frame.subscribe("agentList", undefined, {
        order: "status",
      })
    ).viewKey,
  ).toBe("team:acme/b|status");
  const subscriptionId = "switching:" + JSON.stringify(["agentList", "team:acme/b|status"]);
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId,
      baseRev: 0,
      delta: {
        topic: "agentList",
        viewKey: "team:acme/b|status",
        rev: 1,
        upserts: [{ id: "new-team", label: "live", order: 0 }],
        removes: [],
      },
    },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: "codesense:delta", viewKey: "team:acme/b|status", rev: 1 }),
  );
});

it.each(["sessions", "agentList"])(
  "never delivers a pending old-team %s snapshot after rebind",
  async (topic) => {
    let finish!: (value: HubSnapshot) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    read.mockResolvedValueOnce({
      topic,
      viewKey: "team:acme/b" + (topic === "agentList" ? "|status" : ""),
      rev: 0,
      snapshot: [{ id: "new-team" }],
    });
    const posted = vi.fn();
    const frame = hub.attach("delivery", "team:acme/a", posted, true);
    const options = topic === "agentList" ? { order: "status" as const } : undefined;
    const pending = frame.subscribe(topic, undefined, options);
    await vi.advanceTimersByTimeAsync(0);
    frame.rekey("team:acme/b");
    posted.mockClear();
    finish({
      topic,
      viewKey: "team:acme/a" + (topic === "agentList" ? "|status" : ""),
      rev: 0,
      snapshot: [{ id: "old-team" }],
    });
    const value = await pending;
    expect(value.snapshot).toEqual([{ id: "new-team" }]);
    expect(
      posted.mock.calls.every(([message]) => !String(message.viewKey).startsWith("team:acme/a")),
    ).toBe(true);
  },
);

it("drops stale grant-view posts while a prepared records subscription keeps flowing after rebind", async () => {
  hub.dispose();
  const send = vi.fn();
  let finishPage!: (page: HubSnapshot) => void;
  hub = new LiveHub({
    read: async (topic, viewKey) => ({ topic, viewKey, rev: 0, snapshot: [{ id: topic }] }),
    page: () =>
      new Promise((resolve) => {
        finishPage = resolve;
      }),
    listen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
    readUi: async () => ({}),
    writeUi: async (_, state) => state,
  });
  const frame = hub.attach("scope-wall", "team:acme/a", send, true);
  const recordKey = "records:private:acme:notes";
  await frame.subscribe("agentList", undefined, { viewKey: "team:acme/a|status" });
  await frame.subscribe("records", undefined, { viewKey: recordKey });
  const pendingPage = frame.page("records", "older", recordKey);
  send.mockClear();
  frame.rekey("team:acme/b");
  const push = (topic: string, key: string) =>
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId: "scope-wall:" + JSON.stringify([topic, key]),
        baseRev: 0,
        delta: {
          topic,
          viewKey: key,
          rev: 1,
          upserts: [{ id: topic, label: "updated" }],
          removes: [],
        },
      },
    });
  push("agentList", "team:acme/a|status");
  push("records", recordKey);
  await vi.advanceTimersByTimeAsync(1);
  finishPage({ topic: "records", viewKey: recordKey, rev: 0, snapshot: [{ id: "older" }] });
  expect((await pendingPage).snapshot).toEqual([{ id: "older" }]);
  expect(send.mock.calls.some(([message]) => message.viewKey === "team:acme/a|status")).toBe(false);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "codesense:delta", topic: "records", viewKey: recordKey }),
  );
  expect(
    (await frame.subscribe("records", undefined, { viewKey: recordKey })).snapshot.find(
      (row) => row.id === "records",
    )?.label,
  ).toBe("updated");
  await expect(
    frame.subscribe("agentList", undefined, { viewKey: "team:acme/a|status" }),
  ).rejects.toThrow("scope changed");
});

it("publishes one global theme revision and resolves hidden consumers only on show", async () => {
  const visible = vi.fn(),
    hidden = vi.fn();
  const a = hub.attach("native-a", "team-a", vi.fn(), true, true, visible);
  const b = hub.attach("native-b", "team-b", vi.fn(), false, true, hidden);
  const page = hub.attach("page", "team-c", vi.fn(), true);
  await page.subscribe("theme");
  hub.publishTheme("nord", "dark");
  hub.publishTheme("nord", "dark");
  expect(visible).toHaveBeenCalledTimes(1);
  expect(hidden).not.toHaveBeenCalled();
  expect(await page.subscribe("theme")).toMatchObject({
    viewKey: "all",
    rev: 1,
    snapshot: [{ themeId: "nord", mode: "dark", rev: 1 }],
  });
  b.visible(true);
  expect(hidden).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  a.dispose();
  b.dispose();
  page.dispose();
});

it("delivers a files rename only to its granted team and discards the old view after rekey", async () => {
  read.mockImplementation((async (topic: string, viewKey: string) => ({
    topic,
    viewKey,
    rev: 0,
    snapshot: [],
  })) as any);
  const a = vi.fn(),
    b = vi.fn();
  const fa = hub.attach("files-a", "team:acme/a", a, true);
  const fb = hub.attach("files-b", "team:acme/b", b, true);
  const key = 'team:acme/a|files:["team",null,null,null,null]';
  await fa.subscribe("files", undefined, { viewKey: key, window: [0, 200] });
  a.mockClear();
  b.mockClear();
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "files-a:" + JSON.stringify(["files", key]),
      baseRev: 0,
      delta: {
        topic: "files",
        viewKey: key,
        rev: 1,
        upserts: [{ id: "/new.md", name: "new.md" }],
        removes: ["/old.md"],
      },
    },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(a).toHaveBeenCalledWith(expect.objectContaining({ topic: "files", removes: ["/old.md"] }));
  expect(b).not.toHaveBeenCalled();
  fa.rekey("team:acme/b");
  a.mockClear();
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "files-a:" + JSON.stringify(["files", key]),
      baseRev: 1,
      delta: { topic: "files", viewKey: key, rev: 2, upserts: [{ id: "/other.md" }], removes: [] },
    },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(a).not.toHaveBeenCalled();
  fa.dispose();
  fb.dispose();
});

it("serializes native refresh after combined dashboard UI writes", async () => {
  hub.dispose();
  let state: Record<string, unknown> = { selected: "old" };
  hub = new LiveHub({
    read,
    listen: async () => () => {},
    readUi: async () => ({ ...state }),
    writeUi: async (_key, patch) => {
      state = { ...state, expanded: patch.expanded };
      hub.refreshUi("ui:file-nav", "team:acme/a");
      await Promise.resolve();
      state = { ...state, ...patch };
      return state;
    },
  });
  const frame = hub.attach("files", "team:acme/a", vi.fn(), true);
  await frame.subscribe("ui:file-nav");
  const write = hub.writeUi("ui:file-nav", "team:acme/a", {
    expanded: ["folder"],
    selected: "new",
    scope: "private",
  });
  await vi.advanceTimersByTimeAsync(100);
  expect((await write).snapshot[0]).toMatchObject({
    expanded: ["folder"],
    selected: "new",
    scope: "private",
  });
  expect((await frame.subscribe("ui:file-nav")).snapshot[0]).toMatchObject({
    selected: "new",
    scope: "private",
  });
});

it("retains live files cursor changes when resubscribing after hide/show", async () => {
  const key = "team:acme/a|files:team";
  read.mockResolvedValue({
    topic: "files",
    viewKey: key,
    rev: 0,
    total: 200,
    snapshot: [{ id: "a" }],
  });
  const frame = hub.attach("cursor-files", "team:acme/a", vi.fn(), true);
  const options = { viewKey: key, window: [0, 200] as [number, number] };
  await frame.subscribe("files", undefined, options);
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "cursor-files:" + JSON.stringify(["files", key]),
      baseRev: 0,
      delta: {
        topic: "files",
        viewKey: key,
        rev: 1,
        total: 201,
        cursor: "files:next",
        upserts: [{ id: "new" }],
        removes: [],
      },
    },
  });
  // A since-revision refresh may have no changes; the host must retain its delta metadata.
  read.mockResolvedValue({ topic: "files", viewKey: key, rev: 1, total: 201, deltas: [] } as any);
  frame.visible(false);
  frame.visible(true);
  const restored = await frame.subscribe("files", undefined, options);
  expect(restored.cursor).toBe("files:next");
});

it("keeps an expanded files page window through hide/show", async () => {
  hub.dispose();
  const key = "team:acme/a|files:team";
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: `file-${i}`, name: `${i}.md` }));
  const readFiles = vi.fn(async (_topic: string, _key: string, _since?: number, options?: any) => ({
    topic: "files",
    viewKey: key,
    rev: 0,
    total: 250,
    snapshot: rows.slice(0, options?.window?.[1] ?? 200),
    cursor: options?.window?.[1] === 250 ? undefined : "files:next",
  }));
  hub = new LiveHub({
    read: readFiles,
    page: async () => ({
      topic: "files",
      viewKey: key,
      rev: 0,
      total: 250,
      snapshot: rows.slice(200),
    }),
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_, patch) => patch,
  });
  const frame = hub.attach("files-page", "team:acme/a", vi.fn(), true);
  const options = { viewKey: key, window: [0, 200] as [number, number] };
  await frame.subscribe("files", undefined, options);
  await frame.page("files", "files:next", key);
  frame.visible(false);
  frame.visible(true);
  const restored = await frame.subscribe("files", undefined, { viewKey: key });
  expect(readFiles.mock.calls.at(-1)?.[3]?.window).toEqual([0, 250]);
  expect(restored.snapshot).toHaveLength(250);
  expect(restored.cursor).toBeUndefined();
});

it("delivers an opted-in hidden frame's own data and coalesced invalidations after 2 seconds", async () => {
  const post = vi.fn();
  const frame = hub.attach("inbox", "all", post, true, false, undefined, {
    badge: "live",
    owner: "pane:inbox",
  });
  await frame.subscribe("sessions");
  frame.visible(false);
  post.mockClear();
  for (let rev = 1; rev <= 50; rev++) {
    hub.receive({
      topic: "sessions",
      viewKey: "all",
      rev,
      upserts: [{ id: "a", unread: rev }],
      removes: [],
    });
    events.get("agent-inbox-changed")!({ payload: {} });
  }
  await vi.advanceTimersByTimeAsync(1999);
  expect(post).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(post.mock.calls.map(([m]) => m.type)).toEqual([
    "codesense:delta",
    "codesense:inbox-changed",
  ]);
  expect(post.mock.calls[0][0]).toMatchObject({ rev: 50, upserts: [{ id: "a", unread: 50 }] });
  expect(read).toHaveBeenCalledOnce();
  frame.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps default-off frames stale without hidden data or invalidation delivery", async () => {
  const post = vi.fn();
  const frame = hub.attach("ordinary", "all", post, true);
  await frame.subscribe("sessions");
  frame.visible(false);
  post.mockClear();
  hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [], removes: [] });
  events.get("agent-inbox-changed")!({ payload: {} });
  await vi.advanceTimersByTimeAsync(4000);
  expect(post).not.toHaveBeenCalled();
});

it("allows hidden opted-in subscribe and page, retaining the pane as subscription owner", async () => {
  hub.dispose();
  const page = vi.fn(async () => ({ topic: "inbox", viewKey: "all", rev: 1, snapshot: [] }));
  const scopedRead = vi.fn(
    async (
      _topic: string,
      _view: string,
      _since?: number,
      _options?: { subscriptionId: string },
    ) => ({ topic: "inbox", viewKey: "all", rev: 0, snapshot: [] }),
  );
  hub = new LiveHub({
    read: scopedRead,
    page,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async () => ({}),
  });
  const frame = hub.attach("frame-id", "all", vi.fn(), false, false, undefined, {
    badge: "live",
    owner: "pane:private:acme/inbox",
  });
  let completed = false;
  const result = frame
    .subscribe("inbox")
    .then(() => frame.page("inbox", "older"))
    .then(() => {
      completed = true;
    });
  await vi.advanceTimersByTimeAsync(1);
  expect(completed).toBe(true);
  expect(scopedRead.mock.calls[0][3]!.subscriptionId).toContain("pane:private:acme/inbox");
  await result;
});

it("keeps the four most recently shown hidden frames live and evicts the oldest", async () => {
  const posts = Array.from({ length: 5 }, () => vi.fn());
  const frames = posts.map((post, i) =>
    hub.attach(`pane-${i}`, "all", post, true, false, undefined, { badge: "live" }),
  );
  for (const frame of frames) await frame.subscribe("sessions");
  frames.forEach((frame) => frame.visible(false));
  posts.forEach((post) => post.mockClear());
  hub.receive({ topic: "sessions", viewKey: "all", rev: 1, upserts: [], removes: [] });
  events.get("agent-inbox-changed")!({ payload: {} });
  await vi.advanceTimersByTimeAsync(2000);
  posts.slice(1).forEach((post) => expect(post).toHaveBeenCalled());
  expect(posts[0]).not.toHaveBeenCalled();
  frames[4].dispose();
  await vi.advanceTimersByTimeAsync(2000);
  expect(posts[0]).toHaveBeenCalled();
  posts.forEach((post) => post.mockClear());
  frames[0].visible(true);
  frames[0].visible(false);
  const newest = hub.attach("newest", "all", vi.fn(), false, false, undefined, { badge: "live" });
  posts.forEach((post) => post.mockClear());
  events.get("agent-inbox-changed")!({ payload: {} });
  await vi.advanceTimersByTimeAsync(2000);
  expect(posts[0]).toHaveBeenCalled();
  expect(posts[1]).not.toHaveBeenCalled();
  newest.dispose();
});

it("cancels a pending hidden flush on frame or hub disposal", async () => {
  const post = vi.fn();
  const frame = hub.attach("hidden", "all", post, false, false, undefined, { badge: "live" });
  await frame.subscribe("sessions");
  events.get("agent-inbox-changed")!({ payload: {} });
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  post.mockClear();
  frame.dispose();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(4000);
  expect(post).not.toHaveBeenCalled();
  const other = hub.attach("other", "all", post, false, false, undefined, { badge: "live" });
  await other.subscribe("sessions");
  events.get("agent-inbox-changed")!({ payload: {} });
  hub.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("coalesces only a hidden frame's scoped subscription and throttles the next flush too", async () => {
  read.mockResolvedValue({ topic: "inbox", viewKey: "all", rev: 0, snapshot: [] });
  const post = vi.fn();
  const other = vi.fn();
  const frame = hub.attach("mail", "all", post, true, false, undefined, { badge: "live" });
  const sibling = hub.attach("sibling", "all", other, false, false, undefined, { badge: "live" });
  await frame.subscribe("inbox");
  frame.visible(false);
  const send = (baseRev: number, upserts: HubDelta["upserts"], removes: string[] = []) =>
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId: "mail:inbox",
        baseRev,
        delta: { topic: "inbox", viewKey: "all", rev: baseRev + 1, upserts, removes },
      },
    });
  send(0, [{ id: "arrived", unread: true }, { id: "removed" }]);
  send(1, [{ id: "arrived", unread: false }], ["removed"]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0][0]).toMatchObject({
    type: "codesense:delta",
    rev: 2,
    upserts: [{ id: "arrived", unread: false }],
    removes: ["removed"],
  });
  expect(other).not.toHaveBeenCalled();
  post.mockClear();
  send(2, [{ id: "next" }]);
  await vi.advanceTimersByTimeAsync(1999);
  expect(post).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(post).toHaveBeenCalledOnce();
  frame.visible(true);
  post.mockClear();
  await vi.advanceTimersByTimeAsync(4000);
  expect(post).not.toHaveBeenCalled();
  frame.dispose();
  sibling.dispose();
});

it.each(["scoped overflow", "shared overflow", "shared gap"])(
  "resyncs every queued view before discarding pending data on %s",
  async (path) => {
    read.mockImplementation(async (...args: unknown[]) => ({
      topic: String(args[0]),
      viewKey: String(args[1]),
      rev: 0,
      snapshot: [],
    }));
    const scoped = path === "scoped overflow";
    const topics = scoped ? ["inbox", "records"] : ["sessions", "agentList"];
    const post = vi.fn();
    const frame = hub.attach("overflow", "all", post, false, false, undefined, { badge: "live" });
    for (const topic of topics) await frame.subscribe(topic);
    const send = (topic: string, rev: number) => {
      const delta = { topic, viewKey: "all", rev, upserts: [{ id: topic, rev }], removes: [] };
      if (scoped)
        events.get("codesense:subscription-delta")!({
          payload: { subscriptionId: `overflow:${topic}`, baseRev: rev - 1, delta },
        });
      else hub.receive(delta);
    };
    send(topics[0], 1);
    if (path === "shared gap") send(topics[1], 9);
    else for (let rev = 1; rev <= 256; rev++) send(topics[1], rev);
    expect(post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(
      post.mock.calls.map(([message]) => [message.type, message.topic, message.viewKey]),
    ).toEqual(topics.map((topic) => ["codesense:resync", topic, "all"]));
  },
);

it.each([false, true])(
  "routes read recovery through hidden throttling only when visible=%s",
  async (visible) => {
    let finish!: (value: HubSnapshot) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const post = vi.fn();
    const frame = hub.attach("recover", "all", post, visible, false, undefined, { badge: "live" });
    const pending = frame.subscribe("inbox");
    await vi.advanceTimersByTimeAsync(0);
    events.get("codesense:subscription-delta")!({
      payload: {
        subscriptionId: "recover:inbox",
        baseRev: null,
        delta: { topic: "inbox", viewKey: "all", rev: 1, upserts: [], removes: [] },
      },
    });
    finish({ topic: "inbox", viewKey: "all", rev: 0, snapshot: [] });
    await pending;
    if (!visible) {
      expect(post).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1999);
      expect(post).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "codesense:resync",
      topic: "inbox",
      viewKey: "all",
    });
  },
);

it("retains the pane owner in ordered subscription ids after a team rebind", async () => {
  read.mockImplementation(async (...args: unknown[]) => ({
    topic: String(args[0]),
    viewKey: String(args[1]),
    rev: 0,
    snapshot: [],
  }));
  const frame = hub.attach("ordered", "team:acme/a", vi.fn(), true, false, undefined, {
    badge: "live",
    owner: "pane:agents",
  });
  await frame.subscribe("agentList", undefined, { order: "status" });
  frame.rekey("team:acme/b");
  await frame.subscribe("agentList", undefined, { order: "status" });
  const calls = read.mock.calls as unknown[][];
  expect(calls.map((call) => (call[3] as { subscriptionId: string }).subscriptionId)).toEqual([
    'pane:agents:ordered:["agentList","team:acme/a|status"]',
    'pane:agents:ordered:["agentList","team:acme/b|status"]',
  ]);
});

it.each(["profile", "workspaceConfig", "prefs"])(
  "releases the native %s subscription while paused and resumes from its revision",
  async (topic) => {
    const unsubscribe = vi.fn(async () => {});
    const nativeRead = vi.fn(async (_topic: string, _key: string, _since?: number) => ({
      topic,
      viewKey: "owned",
      rev: 7,
      snapshot: [],
    }));
    const nativeHub = new LiveHub({
      read: nativeRead,
      unsubscribe,
      listen: async () => () => {},
      readUi: async () => ({}),
      writeUi: async () => ({}),
    });
    const frame = nativeHub.attach("configuration", "owned", () => {}, true);
    try {
      await frame.subscribe(topic, undefined, { viewKey: "owned" });
      frame.visible(false);
      await vi.waitFor(() =>
        expect(unsubscribe).toHaveBeenCalledWith(expect.stringContaining(topic), false),
      );
      expect(nativeRead).toHaveBeenCalledTimes(1);
      frame.visible(true);
      await frame.subscribe(topic, undefined, { viewKey: "owned" });
      expect(nativeRead).toHaveBeenCalledTimes(2);
      expect(nativeRead.mock.calls[1][2]).toBe(7);
    } finally {
      frame.dispose();
      nativeHub.dispose();
    }
  },
);

it("windows stories in the grant-derived team and rebinds without delivering the old team's rows", async () => {
  read.mockImplementation((async (topic: string, viewKey: string) => ({
    topic,
    viewKey,
    rev: 0,
    snapshot: [],
    total: 405,
    cursor: "stories:next",
  })) as any);
  const post = vi.fn();
  const frame = hub.attach("story-frame", "team:acme/a", post, true);
  const first = await frame.subscribe("stories");
  expect(first.viewKey).toBe("team:acme/a");
  expect(read).toHaveBeenLastCalledWith(
    "stories",
    "team:acme/a",
    undefined,
    expect.objectContaining({ window: [0, 200] }),
  );
  frame.rekey("team:acme/b");
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: "codesense:resync", topic: "stories", viewKey: "team:acme/b" }),
  );
  post.mockClear();
  events.get("codesense:subscription-delta")!({
    payload: {
      subscriptionId: "story-frame:stories",
      baseRev: 0,
      delta: {
        topic: "stories",
        viewKey: "team:acme/a",
        rev: 1,
        upserts: [{ id: "old-team" }],
        removes: [],
      },
    },
  });
  expect(post).not.toHaveBeenCalled();
  frame.dispose();
});

const inboxChanges = (post: ReturnType<typeof vi.fn>) =>
  post.mock.calls.map(([m]) => m).filter((m) => m.type === "codesense:inbox-changed");

it("carries the committed inbox change's message ids only to frames that can see that team", async () => {
  const post = vi.fn();
  const other = vi.fn();
  hub.attach("inbox", "all", post, true);
  hub.attach("ops", "team:acme/ops", other, true);
  await vi.advanceTimersByTimeAsync(0);
  const team = { org: "acme", team: "backend" };
  events.get("agent-inbox-changed")!({ payload: { changes: [{ team, messageIds: [5] }] } });
  expect(inboxChanges(post)).toEqual([
    { type: "codesense:inbox-changed", changes: [{ team, messageIds: [5] }] },
  ]);
  // Only another team's rows changed, so the ops frame hears nothing.
  expect(inboxChanges(other)).toEqual([]);
  events.get("agent-inbox-changed")!({ payload: null });
  expect(inboxChanges(post).at(-1)).toEqual({ type: "codesense:inbox-changed" });
  expect(inboxChanges(other)).toEqual([{ type: "codesense:inbox-changed" }]);
});

const recordNudges = (post: ReturnType<typeof vi.fn>) =>
  post.mock.calls.map(([m]) => m).filter((m) => m.type === "codesense:session-record-changed");

it("nudges a session record with the session an agent's progress, end or exit names", async () => {
  const post = vi.fn();
  hub.attach("record", "all", post, true);
  await vi.advanceTimersByTimeAsync(0);
  for (const [event, payload] of [
    ["mcp:agent-progress", { sessionId: "tab-1" }],
    ["mcp:agent-done", { sessionId: "tab-1" }],
    ["pty-exit", { session_id: "tab-1" }],
  ] as const) {
    post.mockClear();
    events.get(event)!({ payload });
    expect(recordNudges(post), event).toEqual([
      { type: "codesense:session-record-changed", sessionId: "tab-1" },
    ]);
  }
  // An event that names no session is broad, and progress still nudges the activity listeners.
  post.mockClear();
  events.get("mcp:agent-progress")!({ payload: null });
  expect(recordNudges(post)).toEqual([{ type: "codesense:session-record-changed" }]);
  expect(post.mock.calls.map(([m]) => m.type)).toContain("codesense:agent-activity-changed");
});

it("nudges a session record on every event in the shared record event list", async () => {
  const post = vi.fn();
  hub.attach("record", "all", post, true);
  await vi.advanceTimersByTimeAsync(0);
  for (const event of SESSION_RECORD_EVENTS) {
    post.mockClear();
    events.get(event)!({ payload: { sessionId: "tab-1", sessionIds: ["tab-1"] } });
    expect(recordNudges(post), event).toEqual([
      { type: "codesense:session-record-changed", sessionId: "tab-1" },
    ]);
  }
});

it("nudges a session record on usage stored for its sessions, one nudge per session", async () => {
  const post = vi.fn();
  hub.attach("record", "all", post, true);
  await vi.advanceTimersByTimeAsync(0);
  events.get("session-usage-changed")!({ payload: { sessionIds: ["tab-1", "tab-2"] } });
  expect(recordNudges(post)).toEqual([
    { type: "codesense:session-record-changed", sessionId: "tab-1" },
    { type: "codesense:session-record-changed", sessionId: "tab-2" },
  ]);
});

it("a hidden frame holds one broad record nudge when two sessions changed while it was away", async () => {
  const post = vi.fn();
  const frame = hub.attach("record", "all", post, false);
  await vi.advanceTimersByTimeAsync(0);
  events.get("mcp:agent-done")!({ payload: { sessionId: "tab-1" } });
  events.get("mcp:agent-done")!({ payload: { sessionId: "tab-2" } });
  expect(recordNudges(post)).toEqual([]);
  frame.visible(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(recordNudges(post)).toEqual([{ type: "codesense:session-record-changed" }]);
});

it.each(["before", "after"])(
  "a hidden live team frame keeps broad changes arriving %s named rows on its timed flush",
  async (order) => {
    const post = vi.fn();
    const frame = hub.attach("ops", "team:acme/ops", post, true, false, undefined, {
      badge: "live",
    });
    await vi.advanceTimersByTimeAsync(0);
    frame.visible(false);
    post.mockClear();
    const backend = { org: "acme", team: "backend" };
    events.get("agent-inbox-changed")!({
      payload: { changes: [{ team: backend, messageIds: [5] }] },
    });
    // Nothing is held, so no flush is scheduled.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(post).not.toHaveBeenCalled();
    const ops = { org: "acme", team: "ops" };
    const named = { changes: [{ team: ops, messageIds: [9] }] };
    for (const payload of order === "before" ? [null, named] : [named, null])
      events.get("agent-inbox-changed")!({ payload });
    await vi.advanceTimersByTimeAsync(2000);
    expect(inboxChanges(post)).toHaveLength(2);
    expect(inboxChanges(post)).toEqual(
      expect.arrayContaining([
        { type: "codesense:inbox-changed" },
        { type: "codesense:inbox-changed", changes: [{ team: ops, messageIds: [9] }] },
      ]),
    );
    frame.dispose();
  },
);

it("holds nothing to post for a hidden team frame when only another team's rows changed", async () => {
  const post = vi.fn();
  const frame = hub.attach("ops", "team:acme/ops", post, true);
  await vi.advanceTimersByTimeAsync(0);
  frame.visible(false);
  post.mockClear();
  const backend = { org: "acme", team: "backend" };
  events.get("agent-inbox-changed")!({
    payload: { changes: [{ team: backend, messageIds: [5] }] },
  });
  // Not marked stale either, so showing it re-reads nothing.
  expect(post).not.toHaveBeenCalled();
  frame.visible(true);
  expect(inboxChanges(post)).toEqual([]);
});

it("unions the committed ids per team while a frame is hidden and delivers them when it shows", async () => {
  const post = vi.fn();
  const frame = hub.attach("inbox", "all", post, true);
  await vi.advanceTimersByTimeAsync(0);
  const team = { org: "acme", team: "backend" };
  const ops = { org: "acme", team: "ops" };
  frame.visible(false);
  post.mockClear();
  const committed = events.get("agent-inbox-changed")!;
  committed({ payload: { changes: [{ team, messageIds: [5, 6] }] } });
  committed({
    payload: {
      changes: [
        { team, messageIds: [7] },
        { team: ops, messageIds: [2] },
      ],
    },
  });
  expect(inboxChanges(post)).toEqual([]);
  frame.visible(true);
  expect(inboxChanges(post)).toEqual([
    {
      type: "codesense:inbox-changed",
      changes: [
        { team, messageIds: [5, 6, 7] },
        { team: ops, messageIds: [2] },
      ],
    },
  ]);
});

it.each([
  ["before", [null, { changes: [{ team: { org: "acme", team: "backend" }, messageIds: [5] }] }]],
  ["after", [{ changes: [{ team: { org: "acme", team: "backend" }, messageIds: [5] }] }, null]],
])(
  "keeps broad and named inbox changes when an unnamed change lands %s a named one",
  async (_order, payloads) => {
    const post = vi.fn();
    const frame = hub.attach("inbox", "all", post, true);
    await vi.advanceTimersByTimeAsync(0);
    frame.visible(false);
    post.mockClear();
    for (const payload of payloads) events.get("agent-inbox-changed")!({ payload });
    frame.visible(true);
    expect(inboxChanges(post)).toHaveLength(2);
    expect(inboxChanges(post)).toEqual(
      expect.arrayContaining([
        { type: "codesense:inbox-changed" },
        {
          type: "codesense:inbox-changed",
          changes: [{ team: { org: "acme", team: "backend" }, messageIds: [5] }],
        },
      ]),
    );
  },
);

it("drops held ids for another team when the frame is rekeyed before it shows", async () => {
  const post = vi.fn();
  const frame = hub.attach("inbox", "team:acme/backend", post, true);
  await vi.advanceTimersByTimeAsync(0);
  const backend = { org: "acme", team: "backend" };
  const ops = { org: "acme", team: "ops" };
  frame.visible(false);
  post.mockClear();
  events.get("agent-inbox-changed")!({
    payload: {
      changes: [
        { team: backend, messageIds: [5] },
        { team: ops, messageIds: [9] },
      ],
    },
  });
  events.get("agent-inbox-changed")!({ payload: null });
  frame.rekey("team:acme/ops");
  frame.visible(true);
  const delivered = inboxChanges(post).flatMap((m) => m.changes ?? []);
  expect(delivered).toEqual([{ team: ops, messageIds: [9] }]);
  expect(inboxChanges(post)).toContainEqual({ type: "codesense:inbox-changed" });
});

// A setup write tells every page once, whichever native events the write raises. Each case
// fires the events its write emits, in order, as far apart as a git commit or a bind's
// reconcile can put them, then lets the burst settle.
const setupWrites: [string, string[]][] = [
  ["create_team", ["org-registry-changed"]],
  // CreateTeam, then SetTeamParent: two registry commits.
  ["create_team with a parent", ["org-registry-changed", "org-registry-changed"]],
  ["delete_team", ["org-registry-changed"]],
  ["attach_context_repository", ["context-attachments-changed"]],
  // The registry commit, then the folder's binding after its reconcile.
  ["add_source_repo with a local folder", ["org-registry-changed", "source-attachments-changed"]],
];
// `setupState()` needs machines:read, so only a frame holding it is told the setup changed.
const setupReader = { grants: ["sessions:read", "machines:read"] };
const setupChanges = (post: ReturnType<typeof vi.fn>) =>
  post.mock.calls.filter(([m]) => m.type === "codesense:setup-changed");
for (const [write, emitted] of setupWrites)
  it(`raises one codesense:setup-changed for ${write}`, async () => {
    const post = vi.fn();
    const frame = hub.attach("setup", "all", post, true, false, undefined, setupReader);
    await frame.subscribe("sessions");
    for (const event of emitted) {
      events.get(event)!({ payload: null });
      await vi.advanceTimersByTimeAsync(300);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(setupChanges(post)).toHaveLength(1);
    // A later write is a new change.
    events.get(emitted[0])!({ payload: null });
    await vi.advanceTimersByTimeAsync(500);
    expect(setupChanges(post)).toHaveLength(2);
  });
it("tells the page during a long run of setup events, not only after it", async () => {
  const post = vi.fn();
  const frame = hub.attach("setup-run", "all", post, true, false, undefined, setupReader);
  await frame.subscribe("sessions");
  // A bulk edit: one registry event every 300 ms for 3 s.
  for (let elapsed = 0; elapsed < 2100; elapsed += 300) {
    events.get("org-registry-changed")!({ payload: null });
    await vi.advanceTimersByTimeAsync(300);
  }
  expect(setupChanges(post)).toHaveLength(1);
  for (let elapsed = 2100; elapsed < 3000; elapsed += 300) {
    events.get("org-registry-changed")!({ payload: null });
    await vi.advanceTimersByTimeAsync(300);
  }
  await vi.advanceTimersByTimeAsync(500);
  expect(setupChanges(post)).toHaveLength(2);
});
it("holds a setup change for a hidden page and replays it once on show", async () => {
  const post = vi.fn();
  const frame = hub.attach("setup-hidden", "all", post, false, false, undefined, setupReader);
  const subscribed = frame.subscribe("sessions");
  events.get("org-registry-changed")!({ payload: null });
  events.get("source-attachments-changed")!({ payload: null });
  await vi.advanceTimersByTimeAsync(500);
  expect(setupChanges(post)).toHaveLength(0);
  frame.visible(true);
  await subscribed;
  expect(setupChanges(post)).toHaveLength(1);
});

it("tells setup-changed only to frames holding machines:read", async () => {
  const reader = vi.fn();
  const teamOnly = vi.fn();
  const ungranted = vi.fn();
  const a = hub.attach("setup-reader", "all", reader, true, false, undefined, setupReader);
  const b = hub.attach("setup-team", "all", teamOnly, true, false, undefined, {
    grants: ["sessions:read", "repo:read"],
  });
  const c = hub.attach("setup-none", "all", ungranted, true);
  await Promise.all([a, b, c].map((f) => f.subscribe("sessions")));
  events.get("org-registry-changed")!({ payload: null });
  await vi.advanceTimersByTimeAsync(500);
  expect(setupChanges(reader)).toHaveLength(1);
  expect(setupChanges(teamOnly)).toHaveLength(0);
  expect(setupChanges(ungranted)).toHaveLength(0);
});
it("follows a rebound frame's grant for setup-changed", async () => {
  const post = vi.fn();
  const frame = hub.attach("setup-rebind", "all", post, true, false, undefined, {
    grants: ["repo:read"],
  });
  frame.rekey("all", undefined, ["machines:read"]);
  events.get("org-registry-changed")!({ payload: null });
  await vi.advanceTimersByTimeAsync(500);
  expect(setupChanges(post)).toHaveLength(1);
});

const textMessages = (post: ReturnType<typeof vi.fn>) =>
  post.mock.calls.map(([m]) => m).filter((m) => m.type === "codesense:session-text");

it("sends a session's prose only to frames that watch it and hold sessions:read, with one final per turn", async () => {
  const watching = vi.fn();
  const other = vi.fn();
  const ungranted = vi.fn();
  const read = { grants: ["sessions:read"] };
  const a = hub.attach("text-a", "all", watching, true, false, undefined, read);
  const b = hub.attach("text-b", "all", other, true, false, undefined, read);
  const c = hub.attach("text-c", "all", ungranted, true, false, undefined, { grants: [] });
  await vi.advanceTimersByTimeAsync(0);
  await a.watchText("s1");
  await b.watchText("s2");
  await c.watchText("s1");
  const send = (event: unknown) =>
    events.get("session-text")!({ payload: { sessionId: "s1", event } });
  send({ kind: "prose", turn: "u1", key: "a1", text: "Running the suite." });
  send({ kind: "tool", turn: "u1" });
  send({ kind: "prose", turn: "u1", key: "a3", text: "Green." });
  send({ kind: "end", turn: "u1" });
  send({ kind: "end", turn: "u1" });
  expect(textMessages(watching)).toEqual([
    {
      type: "codesense:session-text",
      sessionId: "s1",
      kind: "prose",
      turn: "u1",
      key: "a1",
      text: "Running the suite.",
    },
    {
      type: "codesense:session-text",
      sessionId: "s1",
      kind: "prose",
      turn: "u1",
      key: "a3",
      text: "Green.",
    },
    {
      type: "codesense:session-text",
      sessionId: "s1",
      kind: "final",
      turn: "u1",
      key: "a3",
      text: "Green.",
    },
  ]);
  expect(textMessages(other)).toEqual([]);
  expect(textMessages(ungranted)).toEqual([]);
  await a.unwatchText("s1");
  send({ kind: "prose", turn: "u2", key: "a5", text: "More." });
  expect(textMessages(watching)).toHaveLength(3);
});

it("holds one host watch per frame and session, and a disposed frame releases its watches", async () => {
  hub.dispose();
  const watchText = vi.fn(async () => {});
  const unwatchText = vi.fn(async () => {});
  hub = new LiveHub({
    read,
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_key, patch) => patch,
    watchText,
    unwatchText,
  });
  const frame = hub.attach("text-own", "all", vi.fn(), true, false, undefined, {
    grants: ["sessions:read"],
  });
  await frame.watchText("s1");
  await frame.watchText("s1");
  await frame.watchText("s2");
  expect(watchText.mock.calls).toEqual([["s1"], ["s2"]]);
  await frame.unwatchText("s2");
  await frame.unwatchText("s2");
  expect(unwatchText.mock.calls).toEqual([["s2"]]);
  frame.dispose();
  expect(unwatchText.mock.calls).toEqual([["s2"], ["s1"]]);
});

it("a frame that joins mid-turn hears the turn so far, and the frame already watching hears nothing twice", async () => {
  const read = { grants: ["sessions:read"] };
  const early = vi.fn();
  const late = vi.fn();
  const a = hub.attach("text-early", "all", early, true, false, undefined, read);
  await vi.advanceTimersByTimeAsync(0);
  await a.watchText("s1");
  const send = (event: unknown) =>
    events.get("session-text")!({ payload: { sessionId: "s1", event } });
  send({ kind: "prose", turn: "u1", key: "a1", text: "Running the suite." });
  send({ kind: "tool", turn: "u1" });
  const b = hub.attach("text-late", "all", late, true, false, undefined, read);
  await b.watchText("s1");
  // The host replays the turn so far for the joiner.
  send({ kind: "prose", turn: "u1", key: "a1", text: "Running the suite." });
  send({ kind: "tool", turn: "u1" });
  send({ kind: "prose", turn: "u1", key: "a3", text: "Green." });
  send({ kind: "end", turn: "u1" });
  const heard = (post: typeof early) => textMessages(post).map((m) => [m.kind, m.key]);
  const turn = [
    ["prose", "a1"],
    ["prose", "a3"],
    ["final", "a3"],
  ];
  expect(heard(early)).toEqual(turn);
  expect(heard(late)).toEqual(turn);
});

// Per-delta cost and view retention.
type HubInternals = {
  views: Map<string, HubSnapshot>;
  uiWrites: Map<string, Promise<unknown>>;
  pendingReads: Map<string, HubDelta[]>;
};
const internals = (target: LiveHub) => target as unknown as HubInternals;
const sizes = (target: LiveHub) => ({
  views: internals(target).views.size,
  uiWrites: internals(target).uiWrites.size,
  pendingReads: internals(target).pendingReads.size,
});
function retentionHub(overrides: Partial<ConstructorParameters<typeof LiveHub>[0]> = {}) {
  return new LiveHub({
    read: async (topic, viewKey) => ({ topic, viewKey, rev: 1, snapshot: [{ id: "r1" }] }),
    unsubscribe: async () => {},
    listen: async () => () => {},
    readUi: async () => ({}),
    writeUi: async (_key, patch) => patch,
    ...overrides,
  });
}
const frozen = (rows: HubRow[]) => rows.map((row) => Object.freeze({ ...row }));
const sessionRows = () => frozen(["c", "a", "b"].map((id) => ({ id, handle: id, status: "idle" })));
const agentRows = () =>
  frozen([
    { id: "x", order: 2, name: "x" },
    { id: "y", order: 1, name: "y" },
    { id: "z", order: 3, name: "z" },
  ]);

function countSorts<T>(run: () => T): { sorts: number; value: T } {
  const sort = vi.spyOn(Array.prototype, "sort");
  try {
    const value = run();
    return { sorts: sort.mock.calls.length, value };
  } finally {
    sort.mockRestore();
  }
}

async function viewAfter(target: LiveHub, topic: string, deltas: HubDelta[]) {
  for (const delta of deltas) target.receive(delta);
  return target.snapshot(topic, "all");
}

it.each([
  ["sessions", sessionRows, { id: "a", handle: "a", status: "working" }],
  ["agentList", agentRows, { id: "x", order: 2, name: "renamed" }],
] as const)(
  "a %s delta that changes no order key does no sort and equals a full rebuild",
  async (topic, rows, update) => {
    const local = retentionHub();
    try {
      local.seed({ topic, viewKey: "all", rev: 1, snapshot: Object.freeze(rows()) as HubRow[] });
      // The first delta after a seed builds the index.
      local.receive({ topic, viewKey: "all", rev: 2, upserts: [], removes: [] });
      const before = await local.snapshot(topic, "all");
      // A write into the old array throws: the patch must copy it.
      Object.freeze(before.snapshot);
      const prior = before.snapshot.find((r) => r.id === update.id);
      const upsert = Object.freeze({ ...update }) as HubRow;
      const counted = webviewPerfCounts();
      const { sorts } = countSorts(() =>
        local.receive({ topic, viewKey: "all", rev: 3, upserts: [upsert], removes: [] }),
      );
      const after = await local.snapshot(topic, "all");
      expect(sorts).toBe(0);
      expect(webviewPerfCounts().liveHubSorts).toBe(counted.liveHubSorts);
      expect(webviewPerfCounts().liveHubPatches).toBe(counted.liveHubPatches + 1);
      expect(after.snapshot).not.toBe(before.snapshot);
      expect(after.snapshot).toEqual(
        orderedRows(topic, [...before.snapshot.filter((r) => r.id !== upsert.id), upsert]),
      );
      expect(after.snapshot.find((r) => r.id === upsert.id)).toBe(upsert);
      expect(before.snapshot.find((r) => r.id === upsert.id)).toBe(prior);
      // The rows the update did not touch are the same objects.
      for (const row of after.snapshot)
        if (row.id !== upsert.id) expect(before.snapshot).toContain(row);
    } finally {
      local.dispose();
    }
  },
);

it.each([
  ["an order-key change", { upserts: [{ id: "x", order: 9, name: "x" }], removes: [] }],
  ["an insert", { upserts: [{ id: "w", order: 0, name: "w" }], removes: [] }],
  ["a remove", { upserts: [], removes: ["y"] }],
])("%s still sorts and matches a full rebuild", async (_name, change) => {
  const local = retentionHub();
  try {
    local.seed({ topic: "agentList", viewKey: "all", rev: 1, snapshot: agentRows() });
    local.receive({ topic: "agentList", viewKey: "all", rev: 2, upserts: [], removes: [] });
    const before = await local.snapshot("agentList", "all");
    const delta = { topic: "agentList", viewKey: "all", rev: 3, ...change } as HubDelta;
    const { sorts } = countSorts(() => local.receive(delta));
    const after = await local.snapshot("agentList", "all");
    const rows = new Map(before.snapshot.map((row) => [row.id, row]));
    for (const id of delta.removes) rows.delete(id);
    for (const row of delta.upserts) rows.set(row.id, row);
    expect(sorts).toBeGreaterThan(0);
    expect(after.snapshot).toEqual(orderedRows("agentList", [...rows.values()]));
    expect(before.snapshot.map((row) => row.id)).toEqual(["y", "x", "z"]);
  } finally {
    local.dispose();
  }
});

it("a delta after a seed or a gap applies to a fresh index", async () => {
  const local = retentionHub();
  try {
    local.seed({ topic: "sessions", viewKey: "all", rev: 1, snapshot: sessionRows() });
    local.receive({ topic: "sessions", viewKey: "all", rev: 2, upserts: [], removes: [] });
    // A newer seed replaces the rows: an update must land on the new rows, not the old index.
    local.seed({
      topic: "sessions",
      viewKey: "all",
      rev: 5,
      snapshot: frozen([{ id: "b" }, { id: "a" }]),
    });
    let view = await viewAfter(local, "sessions", [
      { topic: "sessions", viewKey: "all", rev: 6, upserts: [{ id: "a", v: 1 }], removes: [] },
    ]);
    expect(view.snapshot).toEqual([{ id: "a", v: 1 }, { id: "b" }]);
    // A gap drops the view; the next seed starts over.
    local.receive({ topic: "sessions", viewKey: "all", rev: 9, upserts: [], removes: [] });
    local.seed({ topic: "sessions", viewKey: "all", rev: 9, snapshot: frozen([{ id: "q" }]) });
    view = await viewAfter(local, "sessions", [
      { topic: "sessions", viewKey: "all", rev: 10, upserts: [{ id: "q", v: 2 }], removes: [] },
      { topic: "sessions", viewKey: "all", rev: 11, upserts: [{ id: "q", v: 3 }], removes: [] },
    ]);
    expect(view.snapshot).toEqual([{ id: "q", v: 3 }]);
  } finally {
    local.dispose();
  }
});

it("a scoped subscription applies its deltas through the same patch: no sort without an order change", async () => {
  const post = vi.fn();
  const local = retentionHub({
    read: async (topic, viewKey) => ({ topic, viewKey, rev: 1, snapshot: sessionRows() }),
  });
  try {
    const frame = local.attach("scoped", "all", post, true);
    await frame.subscribe("records", undefined, { viewKey: "records:one" });
    const subscription = [
      ...(local as unknown as { scoped: Map<string, { value?: HubSnapshot }> }).scoped.values(),
    ][0];
    const apply = (delta: HubDelta) =>
      (local as unknown as { applyScoped: (s: unknown, d: HubDelta) => void }).applyScoped(
        subscription,
        delta,
      );
    apply({ topic: "records", viewKey: "records:one", rev: 2, upserts: [], removes: [] });
    const before = Object.freeze(subscription.value!.snapshot) as HubRow[];
    const prior = before.find((r) => r.id === "b");
    const upsert = Object.freeze({ id: "b", handle: "b", status: "working" });
    const { sorts } = countSorts(() =>
      apply({ topic: "records", viewKey: "records:one", rev: 3, upserts: [upsert], removes: [] }),
    );
    expect(sorts).toBe(0);
    expect(subscription.value!.snapshot).toEqual(
      orderedRows("records", [...before.filter((r) => r.id !== "b"), upsert]),
    );
    expect(subscription.value!.snapshot).not.toBe(before);
    expect(before.find((r) => r.id === "b")).toBe(prior);
  } finally {
    local.dispose();
  }
});

it("opening then closing 50 watches and 50 seeding frames returns the view cache to its baseline", async () => {
  const local = retentionHub();
  try {
    const baseline = sizes(local);
    const stops: Array<() => void> = [];
    for (let i = 0; i < 50; i++)
      stops.push(local.watch("messageDelivery", `team:o/t${i}`, () => {}));
    const frames = [];
    for (let i = 0; i < 50; i++) {
      const frame = local.attach(`page-${i}`, "team:o/t", () => {}, true);
      const viewKey = `team:o/t|frame:page-${i}`;
      local.seed({ topic: "agentDefinitions", viewKey, rev: 1, snapshot: [{ id: "d" }] }, frame);
      await frame.subscribe("agentDefinitions", undefined, { viewKey });
      frames.push(frame);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(sizes(local).views).toBeGreaterThanOrEqual(100);
    for (const stop of stops) stop();
    for (const frame of frames) frame.dispose();
    expect(sizes(local)).toEqual(baseline);
    // Keys seeded or read with no holder are bounded.
    for (let i = 0; i < 40; i++)
      local.seed({ topic: "messageDelivery", viewKey: `team:o/u${i}`, rev: 1, snapshot: [] });
    await local.snapshot("sessions", "all");
    expect(sizes(local).views).toBeLessThanOrEqual(16);
  } finally {
    local.dispose();
  }
});

it("a view another holder still has survives a release; rekey releases the old key", async () => {
  const local = retentionHub();
  try {
    const key = JSON.stringify(["messageDelivery", "team:o/a"]);
    const first = local.watch("messageDelivery", "team:o/a", () => {});
    const second = local.watch("messageDelivery", "team:o/a", () => {});
    await vi.advanceTimersByTimeAsync(0);
    first();
    expect(internals(local).views.has(key)).toBe(true);
    second();
    expect(internals(local).views.has(key)).toBe(false);

    const frame = local.attach("page", "team:o/a", () => {}, true);
    await frame.subscribe("messageDelivery");
    const seeded = "team:o/a|frame:page";
    local.seed({ topic: "agentDefinitions", viewKey: seeded, rev: 1, snapshot: [] }, frame);
    expect(internals(local).views.has(key)).toBe(true);
    frame.rekey("team:o/b");
    expect(internals(local).views.has(key)).toBe(false);
    expect(internals(local).views.has(JSON.stringify(["agentDefinitions", seeded]))).toBe(false);
    await frame.subscribe("messageDelivery");
    expect(internals(local).views.has(JSON.stringify(["messageDelivery", "team:o/b"]))).toBe(true);
    frame.dispose();
    expect(sizes(local)).toEqual({ views: 0, uiWrites: 0, pendingReads: 0 });
  } finally {
    local.dispose();
  }
});

it("writeUi still resolves when its last holder leaves during the write, then the write is not retained", async () => {
  let finish!: (state: Record<string, unknown>) => void;
  const local = retentionHub({
    writeUi: () => new Promise((resolve) => (finish = resolve)),
  });
  try {
    const frame = local.attach("page", "all", () => {}, true);
    await frame.subscribe("ui:slot");
    const write = local.writeUi("ui:slot", "all", { open: true });
    await vi.advanceTimersByTimeAsync(0);
    frame.dispose();
    finish({ open: true });
    await vi.advanceTimersByTimeAsync(50);
    await expect(write).resolves.toMatchObject({ snapshot: [{ id: "ui:slot", open: true }] });
    expect(sizes(local).uiWrites).toBe(0);
    expect(sizes(local).views).toBeLessThanOrEqual(16);
  } finally {
    local.dispose();
  }
});

it("a read that finishes after its key was released does not hold it", async () => {
  let reply!: () => void;
  const local = retentionHub({
    read: (topic, viewKey) =>
      new Promise((resolve) => {
        reply = () => resolve({ topic, viewKey, rev: 1, snapshot: [] });
      }),
  });
  try {
    const key = JSON.stringify(["messageDelivery", "team:o/late"]);
    const stop = local.watch("messageDelivery", "team:o/late", () => {});
    await vi.advanceTimersByTimeAsync(0);
    local.receive({
      topic: "messageDelivery",
      viewKey: "team:o/late",
      rev: 2,
      upserts: [],
      removes: [],
    });
    expect(sizes(local).pendingReads).toBe(1);
    stop();
    reply();
    await vi.advanceTimersByTimeAsync(0);
    expect(sizes(local).pendingReads).toBe(0);
    // Unheld, it is only an LRU entry: newer unheld keys push it out.
    for (let i = 0; i < 16; i++)
      local.seed({ topic: "messageDelivery", viewKey: `team:o/n${i}`, rev: 1, snapshot: [] });
    expect(internals(local).views.has(key)).toBe(false);
  } finally {
    local.dispose();
  }
});

it("a read that settles after the hub was disposed releases nothing the next lifetime holds", async () => {
  const replies: Array<() => void> = [];
  const local = retentionHub({
    read: (topic, viewKey) =>
      new Promise((resolve) =>
        replies.push(() => resolve({ topic, viewKey, rev: 1, snapshot: [] })),
      ),
  });
  try {
    const key = JSON.stringify(["messageDelivery", "team:o/a"]);
    const stale = local.snapshot("messageDelivery", "team:o/a");
    await vi.advanceTimersByTimeAsync(0);
    local.dispose();
    const stop = local.watch("messageDelivery", "team:o/a", () => {});
    await vi.advanceTimersByTimeAsync(0);
    replies[0]();
    await stale;
    replies[1]();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 20; i++)
      local.seed({ topic: "messageDelivery", viewKey: `team:o/n${i}`, rev: 1, snapshot: [] });
    expect(internals(local).views.has(key)).toBe(true);
    stop();
    expect(internals(local).views.has(key)).toBe(false);
  } finally {
    local.dispose();
  }
});

it.each([
  ["files", { id: "f", kind: "file", name: "b" }, [{ kind: "dir" }, { name: "0" }]],
  [
    "inbox",
    { id: "m", createdAt: 5, messageId: 5 },
    [{ rowType: "counts" }, { createdAt: 99 }, { createdAt: 5, messageId: 1 }],
  ],
  [
    "inbox",
    { id: "m", message: { createdAtMs: 5 }, messageId: 5 },
    [{ message: { createdAtMs: 99 } }],
  ],
  ["records", { id: "r", order: 2 }, [{ order: 9 }, { order: 0 }]],
  ["pins", { id: "p", order: 2 }, [{ order: 9 }]],
] as const)("a %s row whose comparator field changes is sorted again", (topic, row, changes) => {
  const others: HubRow[] = [
    { id: "a", kind: "file", name: "a", createdAt: 3, messageId: 3, order: 1 },
    { id: "z", kind: "file", name: "c", createdAt: 7, messageId: 7, order: 3 },
  ];
  for (const change of changes) {
    const local = retentionHub();
    try {
      local.seed({ topic, viewKey: "all", rev: 1, snapshot: [...others, { ...row }] });
      local.receive({ topic, viewKey: "all", rev: 2, upserts: [], removes: [] });
      const moved = { ...row, ...change } as HubRow;
      const { sorts } = countSorts(() =>
        local.receive({ topic, viewKey: "all", rev: 3, upserts: [moved], removes: [] }),
      );
      expect(sorts).toBeGreaterThan(0);
      expect(internals(local).views.get(JSON.stringify([topic, "all"]))!.snapshot).toEqual(
        orderedRows(topic, [...others, moved]),
      );
    } finally {
      local.dispose();
    }
  }
});

it("a frame disposed after the hub was disposed releases nothing the next lifetime holds", async () => {
  const local = retentionHub();
  try {
    const key = JSON.stringify(["messageDelivery", "team:o/a"]);
    const old = local.attach("old", "team:o/a", () => {}, true);
    await old.subscribe("messageDelivery");
    local.dispose();
    const stop = local.watch("messageDelivery", "team:o/a", () => {});
    await vi.advanceTimersByTimeAsync(0);
    old.dispose();
    expect(internals(local).views.has(key)).toBe(true);
    stop();
    expect(internals(local).views.has(key)).toBe(false);
  } finally {
    local.dispose();
  }
});

it.each([
  ["before", [[], [7]]],
  ["after", [[7], []]],
])(
  "keeps a held team-wide inbox change team-wide when named ids land %s it",
  async (_order, ids) => {
    const post = vi.fn();
    const frame = hub.attach("inbox", "all", post, true);
    await vi.advanceTimersByTimeAsync(0);
    const team = { org: "acme", team: "backend" };
    frame.visible(false);
    post.mockClear();
    for (const messageIds of ids)
      events.get("agent-inbox-changed")!({ payload: { changes: [{ team, messageIds }] } });
    frame.visible(true);
    expect(inboxChanges(post)).toEqual([
      { type: "codesense:inbox-changed", changes: [{ team, messageIds: [] }] },
    ]);
  },
);

// Field patches from the host, and the host holds that mirror the cache.
const SESSIONS = JSON.stringify(["sessions", "all"]);
const hubDeltas = (post: ReturnType<typeof vi.fn>) =>
  post.mock.calls.map(([m]) => m).filter((m) => m.type === "codesense:delta");
const sessionsHub = () =>
  retentionHub({
    read: async (topic, viewKey) => ({ topic, viewKey, rev: 1, snapshot: sessionRows() }),
  });
/** A hub whose reads take a host hold, as `live_hub_subscribe` does, recording releases.
 *  Generations only grow, from `issued` on. */
function holdingHub(overrides: Partial<ConstructorParameters<typeof LiveHub>[0]> = {}, issued = 0) {
  let generation = issued;
  const read = vi.fn(async (topic: string, viewKey: string) => ({
    topic,
    viewKey,
    rev: 1,
    snapshot: [{ id: "r1" }],
    hold: ++generation,
  }));
  const release = vi.fn(async (_topic: string, _viewKey: string, _generation: number) => {});
  const releaseOwner = vi.fn(async () => generation);
  const local = retentionHub({ read, release, releaseOwner, ...overrides });
  return { local, read, release, releaseOwner };
}

it("applies a field patch to the cached row and posts full rows on the visible path, the hidden fold and to watchers", async () => {
  const local = sessionsHub();
  try {
    const visible = vi.fn();
    const hidden = vi.fn();
    const shown = local.attach("shown", "all", visible, true);
    const away = local.attach("away", "all", hidden, true, false, undefined, { badge: "live" });
    await shown.subscribe("sessions");
    await away.subscribe("sessions");
    away.visible(false);
    const watched = vi.fn();
    const stop = local.watch("sessions", "all", watched);
    await vi.advanceTimersByTimeAsync(0);
    visible.mockClear();
    hidden.mockClear();
    const seeded = internals(local).views.get(SESSIONS)!.snapshot;
    local.receive({
      topic: "sessions",
      viewKey: "all",
      rev: 2,
      upserts: [],
      patches: [{ id: "a", set: { status: "working" }, unset: ["handle"] }],
      removes: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(hubDeltas(visible)).toEqual([
      {
        type: "codesense:delta",
        topic: "sessions",
        viewKey: "all",
        rev: 2,
        upserts: [{ id: "a", status: "working" }],
        removes: [],
      },
    ]);
    local.receive({
      topic: "sessions",
      viewKey: "all",
      rev: 3,
      upserts: [{ id: "d", handle: "d", status: "idle" }],
      patches: [{ id: "b", set: { status: null }, unset: [] }],
      removes: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    const b = { id: "b", handle: "b", status: null };
    const d = { id: "d", handle: "d", status: "idle" };
    expect(hubDeltas(visible).at(-1)).toMatchObject({ rev: 3, upserts: [d, b] });
    expect(watched).toHaveBeenLastCalledWith(
      expect.objectContaining({ rev: 3 }),
      expect.objectContaining({ upserts: [d, b] }),
    );
    await vi.advanceTimersByTimeAsync(LIVE_HIDDEN_THROTTLE_MS);
    expect(hubDeltas(hidden)).toEqual([
      expect.objectContaining({
        rev: 3,
        baseRev: 1,
        upserts: [{ id: "a", status: "working" }, d, b],
      }),
    ]);
    for (const post of [visible, hidden])
      expect(hubDeltas(post).every((m) => !("patches" in m))).toBe(true);
    expect(internals(local).views.get(SESSIONS)!.snapshot).toEqual([
      { id: "a", status: "working" },
      b,
      { id: "c", handle: "c", status: "idle" },
      d,
    ]);
    // The seeded rows are frozen: the patch built new rows rather than writing into them.
    expect(seeded.find((row) => row.id === "a")).toEqual({ id: "a", handle: "a", status: "idle" });
    stop();
  } finally {
    local.dispose();
  }
});

it("a patch with no cached base view, or naming a row the view lacks, resyncs and never guesses", async () => {
  const local = sessionsHub();
  try {
    const post = vi.fn();
    const frame = local.attach("page", "all", post, true);
    await frame.subscribe("sessions");
    await vi.advanceTimersByTimeAsync(0);
    const patch = (rev: number, id: string): HubDelta => ({
      topic: "sessions",
      viewKey: "all",
      rev,
      upserts: [],
      patches: [{ id, set: { status: "working" }, unset: [] }],
      removes: [],
    });
    for (const delta of [patch(2, "missing"), patch(3, "a")]) {
      post.mockClear();
      local.receive(delta);
      await vi.advanceTimersByTimeAsync(0);
      expect(internals(local).views.has(SESSIONS)).toBe(false);
      expect(post.mock.calls.map(([m]) => m)).toEqual([
        { type: "codesense:resync", topic: "sessions", viewKey: "all" },
      ]);
    }
  } finally {
    local.dispose();
  }
});

it("a patch that arrives while its view is read applies after the seed", async () => {
  let reply!: () => void;
  const local = retentionHub({
    read: (topic, viewKey) =>
      new Promise((resolve) => {
        reply = () => resolve({ topic, viewKey, rev: 1, snapshot: sessionRows() });
      }),
  });
  try {
    const read = local.snapshot("sessions", "all");
    await vi.advanceTimersByTimeAsync(0);
    local.receive({
      topic: "sessions",
      viewKey: "all",
      rev: 2,
      upserts: [],
      patches: [{ id: "a", set: { status: "working" }, unset: [] }],
      removes: [],
    });
    reply();
    const view = await read;
    expect(view.rev).toBe(2);
    expect(view.snapshot.find((row) => row.id === "a")).toEqual({
      id: "a",
      handle: "a",
      status: "working",
    });
  } finally {
    local.dispose();
  }
});

it("replaying the host's golden patch trace yields the rows the host holds", async () => {
  const local = retentionHub({ read: async () => patchTrace.initial as HubSnapshot });
  try {
    const watched = vi.fn();
    const stop = local.watch("pins", "all", watched);
    await vi.advanceTimersByTimeAsync(0);
    for (const delta of patchTrace.deltas) local.receive(delta as unknown as HubDelta);
    await vi.advanceTimersByTimeAsync(0);
    const [view, change] = watched.mock.calls.at(-1)!;
    expect(view).toEqual(patchTrace.final);
    expect(change.upserts).toEqual(
      expect.arrayContaining(
        patchTrace.final.snapshot.filter((row) => ["a", "b", "d"].includes(row.id)),
      ),
    );
    stop();
  } finally {
    local.dispose();
  }
});

it("releases a host hold only when its view leaves the cache, never on a gap or resync", async () => {
  const { local, release } = holdingHub();
  try {
    const frame = local.attach("page", "all", () => {}, true);
    await frame.subscribe("sessions");
    local.receive({ topic: "sessions", viewKey: "all", rev: 9, upserts: [], removes: [] });
    expect(internals(local).views.has(SESSIONS)).toBe(false);
    await local.resync("sessions", "all");
    expect(release).not.toHaveBeenCalled();
    frame.dispose();
    // The latest read's hold: a late release of the first would be a no-op on the host.
    expect(release.mock.calls).toEqual([["sessions", "all", 2]]);
  } finally {
    local.dispose();
  }
});

it("an unheld view the LRU drops releases its host hold, and its next read holds it again", async () => {
  const { local, read, release } = holdingHub();
  try {
    for (let i = 0; i <= MAX_UNHELD_VIEWS; i++)
      await local.snapshot("messageDelivery", `team:o/t${i}`);
    expect(release.mock.calls).toEqual([["messageDelivery", "team:o/t0", 1]]);
    read.mockClear();
    await local.snapshot("messageDelivery", "team:o/t0");
    expect(read).toHaveBeenCalledTimes(1);
    // That read pushed the next oldest out, then this one's own hold goes with its eviction.
    for (let i = 0; i < MAX_UNHELD_VIEWS; i++)
      await local.snapshot("messageDelivery", `team:o/n${i}`);
    expect(release).toHaveBeenCalledWith("messageDelivery", "team:o/t0", MAX_UNHELD_VIEWS + 2);
  } finally {
    local.dispose();
  }
});

it("start drops an earlier page's holds before the first read, and forgets views seeded under them", async () => {
  let finish!: (through: number) => void;
  const releaseOwner = vi.fn(() => new Promise<number>((resolve) => (finish = resolve)));
  const { local, read } = holdingHub({ releaseOwner }, 5);
  try {
    const seeded = JSON.stringify(["agentDefinitions", "native"]);
    const seed = (hold: number) =>
      local.seed({ topic: "agentDefinitions", viewKey: "native", rev: hold, snapshot: [], hold });
    // A prepare that resolved before the hub started holds under the page's earlier holds.
    seed(3);
    const first = local.snapshot("sessions", "all");
    await vi.advanceTimersByTimeAsync(0);
    expect(releaseOwner).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    finish(5);
    await first;
    expect(read).toHaveBeenCalledTimes(1);
    expect(internals(local).views.has(seeded)).toBe(false);
    // A prepare from before the release that lands after it is not cached either.
    seed(4);
    expect(internals(local).views.has(seeded)).toBe(false);
    seed(6);
    expect(internals(local).views.has(seeded)).toBe(true);
  } finally {
    local.dispose();
  }
});

it("keeps the host's hold generation out of the views frames read", async () => {
  const { local } = holdingHub();
  try {
    const frame = local.attach("page", "all", () => {}, true);
    const reply = await frame.subscribe("sessions");
    expect(reply).not.toHaveProperty("hold");
    local.seed({ topic: "agentDefinitions", viewKey: "all", rev: 1, snapshot: [], hold: 9 });
    expect(await frame.subscribe("agentDefinitions")).not.toHaveProperty("hold");
  } finally {
    local.dispose();
  }
});

it("a gap on an unheld view drops it from the cache and releases its host hold", async () => {
  const { local, release } = holdingHub();
  try {
    await local.snapshot("messageDelivery", "team:o/a");
    local.receive({
      topic: "messageDelivery",
      viewKey: "team:o/a",
      rev: 9,
      upserts: [],
      removes: [],
    });
    expect(internals(local).views.has(JSON.stringify(["messageDelivery", "team:o/a"]))).toBe(false);
    expect(release.mock.calls).toEqual([["messageDelivery", "team:o/a", 1]]);
  } finally {
    local.dispose();
  }
});

it("a page adds only the rows the view lacks, in order, and keeps the view's own copy", () => {
  const row = (id: string, order: number, v = "view") => ({ id, order, v });
  const current = [row("a", 1), row("c", 3)];
  const merged = mergePage("records", current, [row("c", 3, "page"), row("b", 2, "page")]);
  expect(merged).toEqual([row("a", 1), row("b", 2, "page"), row("c", 3)]);
  // Nothing new and already in order: the same rows.
  expect(mergePage("records", current, [row("a", 1, "page")])).toBe(current);
  // Out of order with nothing new: sorted, as before.
  expect(mergePage("records", [row("c", 3), row("a", 1)], []).map((r) => r.id)).toEqual(["a", "c"]);
  // A page repeating an id keeps its last copy.
  expect(mergePage("records", [], [row("b", 2, "1"), row("b", 2, "2")])).toEqual([
    row("b", 2, "2"),
  ]);
});
