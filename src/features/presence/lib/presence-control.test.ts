// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import {
  type PresenceControl,
  type PresenceDraws,
  forgetRole,
  letUse,
  presenceControlOf,
  presenceDraws,
  resetPresenceControlsForTests,
  setHidden,
  takeBack,
  takeBackAll,
  usePresenceControl,
} from "./presence-control";

const atlas = { role: "role:atlas" };
const lark = { role: "_worker/acme/default/lark" };

afterEach(() => resetPresenceControlsForTests());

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

it("Take back all ends every agent's use of the apps and keeps hidden faces hidden", () => {
  letUse(atlas);
  letUse(lark);
  setHidden(lark, true);
  takeBackAll();
  expect(presenceControlOf(atlas)).toEqual({ present: false, hidden: false });
  expect(presenceControlOf(lark)).toEqual({ present: false, hidden: true });
});

it("present ends when the agent ends", () => {
  letUse(atlas);
  forgetRole(atlas.role);
  expect(presenceControlOf(atlas).present).toBe(false);
});

it("a surface reading the setting redraws at once", () => {
  const { result } = renderHook(() => usePresenceControl(atlas));
  expect(result.current.present).toBe(false);
  act(() => letUse(atlas));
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
