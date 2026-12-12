// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// A fake engine: it keeps the set (one agent present at a time) and answers each change with the
// whole snapshot.
const engine = vi.hoisted(() => ({
  byRole: {} as Record<string, { present: boolean; hidden: boolean }>,
  refuse: false,
}));
vi.mock("@/tauri/commands", () => ({
  presencePresentGet: vi.fn(async () => ({ byRole: { ...engine.byRole } })),
  presenceControlSet: vi.fn(
    async (role: string, patch: { present?: boolean; hidden?: boolean }) => {
      if (engine.refuse) throw new Error("refused");
      // One agent at a time, as the engine keeps it.
      if (patch.present)
        for (const other of Object.keys(engine.byRole))
          engine.byRole[other] = { ...engine.byRole[other]!, present: false };
      const now = engine.byRole[role] ?? { present: false, hidden: false };
      engine.byRole[role] = { ...now, ...patch };
      return { byRole: { ...engine.byRole } };
    },
  ),
  presenceTakeBackAll: vi.fn(async () => {
    for (const role of Object.keys(engine.byRole))
      engine.byRole[role] = { ...engine.byRole[role]!, present: false };
    return { byRole: { ...engine.byRole } };
  }),
}));

import { presencePresentGet } from "@/tauri/commands";
import {
  type PresenceControl,
  type PresenceDraws,
  applyPresentSnapshot,
  letUse,
  presenceControlOf,
  presenceDraws,
  refreshPresentSet,
  resetPresenceControlsForTests,
  setHidden,
  takeBack,
  takeBackAll,
  usePresenceControl,
} from "./presence-control";

const atlas = { role: "role:atlas" };
const lark = { role: "_worker/acme/default/lark" };

afterEach(() => {
  resetPresenceControlsForTests();
  engine.byRole = {};
  engine.refuse = false;
});

it("no agent uses the person's apps until the person lets it, kept per role", () => {
  expect(presenceControlOf(atlas)).toEqual({ present: false, hidden: false });
  letUse(atlas);
  expect(presenceControlOf(atlas).present).toBe(true);
  expect(presenceControlOf(lark).present).toBe(false);
  // A session that takes over the role keeps it.
  expect(presenceControlOf({ role: "role:atlas" }).present).toBe(true);
  takeBack(atlas);
  expect(presenceControlOf(atlas).present).toBe(false);
});

it("one agent at a time: letting another in takes the first back at once", async () => {
  letUse(atlas);
  letUse(lark);
  expect(presenceControlOf(atlas).present).toBe(false);
  expect(presenceControlOf(lark).present).toBe(true);
  await waitFor(() => expect(engine.byRole["_worker/acme/default/lark"]?.present).toBe(true));
  expect(presenceControlOf(atlas).present).toBe(false);
});

it("Take back all ends every agent's use of the apps and keeps hidden faces hidden", () => {
  letUse(atlas);
  setHidden(lark, true);
  takeBackAll();
  expect(presenceControlOf(atlas)).toEqual({ present: false, hidden: false });
  expect(presenceControlOf(lark)).toEqual({ present: false, hidden: true });
});

it("the engine's snapshot is the set: an agent that ended drops out", () => {
  letUse(atlas);
  applyPresentSnapshot({ byRole: {} });
  expect(presenceControlOf(atlas).present).toBe(false);
});

it("a change shows at once, and a change the engine refuses reads its set again", async () => {
  letUse(atlas);
  await waitFor(() => expect(engine.byRole["role:atlas"]?.present).toBe(true));
  engine.refuse = true;
  takeBack(atlas);
  expect(presenceControlOf(atlas).present).toBe(false);
  await waitFor(() => expect(presenceControlOf(atlas).present).toBe(true));
});

it("a read of the set that answers after a newer snapshot keeps the newer one", async () => {
  let answer!: (snapshot: {
    byRole: Record<string, { present: boolean; hidden: boolean }>;
  }) => void;
  vi.mocked(presencePresentGet).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  const read = refreshPresentSet();
  // The engine's event lands first: atlas was let in.
  applyPresentSnapshot({ byRole: { [atlas.role]: { present: true, hidden: false } } });
  // Then the read, taken before it, answers with the old set.
  answer({ byRole: {} });
  await read;
  expect(presenceControlOf(atlas).present).toBe(true);
});

it("a surface reading the setting redraws at once", () => {
  const { result } = renderHook(() => usePresenceControl(atlas));
  expect(result.current.present).toBe(false);
  act(() => {
    letUse(atlas);
  });
  expect(result.current.present).toBe(true);
});

it("present agents are drawn in full, others by their face where they work, hidden ones not at all", () => {
  const draws = (control: PresenceControl, waiting = false): PresenceDraws =>
    presenceDraws(control, waiting);
  expect(draws({ present: true, hidden: false })).toEqual({
    overlay: true,
    face: false,
    badge: false,
  });
  expect(draws({ present: false, hidden: false })).toEqual({
    overlay: false,
    face: true,
    badge: false,
  });
  expect(draws({ present: false, hidden: true })).toEqual({
    overlay: false,
    face: false,
    badge: false,
  });
  // ✋ shows whatever the setting.
  expect(draws({ present: false, hidden: true }, true).badge).toBe(true);
  expect(draws({ present: true, hidden: false }, true).badge).toBe(true);
});
