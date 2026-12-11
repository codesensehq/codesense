// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { selectSessionPlace, type PlaceInput } from "./session-place";

const base: PlaceInput = {
  teamKey: "org/team",
  headless: false,
  offlineMachine: null,
  tab: {
    teamKey: "org/team",
    workspaceId: "ws-1",
    tabId: "tab-1",
    sessionId: "s-1",
    state: "running",
  },
  workspaceOpen: true,
  area: null,
  ownerElsewhere: null,
  areaHidden: false,
  mainSlot: true,
  tileKey: "tab-1",
};
const at = (patch: Partial<PlaceInput>): PlaceInput => ({ ...base, ...patch });

describe("selectSessionPlace", () => {
  it("places a tab in the primary area (main) with its workspace and tab", () => {
    expect(selectSessionPlace(base)).toEqual({
      kind: "tab",
      teamKey: "org/team",
      workspaceId: "ws-1",
      tabId: "tab-1",
      tileKey: "tab-1",
      area: null,
      sessionId: "s-1",
      inBottom: false,
      showArea: false,
      minimized: false,
    });
  });

  it("names the bound area for a workspace a slot shows (bottom, or any registered one)", () => {
    expect(selectSessionPlace(at({ area: "bottom" }))).toMatchObject({
      kind: "tab",
      area: "bottom",
    });
    expect(selectSessionPlace(at({ area: "fourth" }))).toMatchObject({
      kind: "tab",
      area: "fourth",
    });
  });

  it("marks a tab in the bottom slot while main holds workspaces, and only there", () => {
    expect(selectSessionPlace(at({ area: "bottom" }))).toMatchObject({ inBottom: true });
    expect(selectSessionPlace(at({ area: "fourth" }))).toMatchObject({ inBottom: false });
    expect(selectSessionPlace(base)).toMatchObject({ inBottom: false });
    expect(selectSessionPlace(at({ area: "bottom", mainSlot: false }))).toMatchObject({
      inBottom: false,
    });
  });

  it("asks to show the only workspace slot when ⌘\\ hid it, and only then", () => {
    const only = { area: "bottom", mainSlot: false };
    expect(selectSessionPlace(at({ ...only, areaHidden: true }))).toMatchObject({
      showArea: true,
    });
    expect(selectSessionPlace(at({ ...only, areaHidden: false }))).toMatchObject({
      showArea: false,
    });
    // With main a workspace slot, a click never shows it (D67).
    expect(selectSessionPlace(at({ area: "bottom", areaHidden: true }))).toMatchObject({
      showArea: false,
      inBottom: true,
    });
  });

  it("names the window that holds a tab another window shows", () => {
    expect(selectSessionPlace(at({ ownerElsewhere: "satellite-2" }))).toEqual({
      kind: "window",
      window: "satellite-2",
      tileKey: "tab-1",
    });
  });

  it("marks a tab of a minimized workspace", () => {
    expect(
      selectSessionPlace(at({ tab: { ...base.tab!, state: "minimized" }, workspaceOpen: false })),
    ).toMatchObject({ kind: "tab", minimized: true });
  });

  it("is no-tab for a session with no tab, a hidden tab, or a closed workspace", () => {
    expect(selectSessionPlace(at({ tab: null }))).toEqual({ kind: "no-tab" });
    expect(selectSessionPlace(at({ tab: { ...base.tab!, state: "hidden" } }))).toEqual({
      kind: "no-tab",
    });
    expect(selectSessionPlace(at({ workspaceOpen: false }))).toEqual({ kind: "no-tab" });
  });

  it("is no-tab, never another place, for a tab indexed under another context repo", () => {
    expect(selectSessionPlace(at({ tab: { ...base.tab!, teamKey: "org/other" } }))).toEqual({
      kind: "no-tab",
    });
  });

  it("is headless for a session with no terminal, and offline for an unreachable machine's", () => {
    expect(selectSessionPlace(at({ tab: null, headless: true }))).toEqual({ kind: "headless" });
    expect(selectSessionPlace(at({ tab: null, offlineMachine: "Studio" }))).toEqual({
      kind: "offline",
      machine: "Studio",
    });
  });

  it("keeps an offline machine's tab as a tab (it shows as it last was)", () => {
    expect(selectSessionPlace(at({ offlineMachine: "Studio" }))).toMatchObject({ kind: "tab" });
  });

  it("does not change its input", () => {
    const input = Object.freeze(at({ area: "bottom" }));
    expect(() => selectSessionPlace(input)).not.toThrow();
  });
});
