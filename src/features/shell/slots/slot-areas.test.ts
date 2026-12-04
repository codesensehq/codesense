// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";

import { areaScope, registerSlotArea, slotAreas, useSlotAreas } from "./slot-areas";

const TEAM = "acme:default";

afterEach(() => useSlotAreas.setState({ areas: [], bindings: {} }));

describe("slot areas", () => {
  it("holds an area while registered, and drops it on unregister", () => {
    const unregister = registerSlotArea({ id: "one", primary: true, landmark: "tiles" });
    expect(slotAreas()).toEqual([{ id: "one", primary: true, landmark: "tiles" }]);
    unregister();
    expect(slotAreas()).toEqual([]);
  });

  it("keeps only the declared fields", () => {
    const extra = { id: "one", primary: false, landmark: "area:one", label: "One" } as const;
    registerSlotArea(extra);
    expect(Object.keys(slotAreas()[0]!).sort()).toEqual(["id", "landmark", "primary"]);
  });

  it("throws on a duplicate id or a second primary area", () => {
    registerSlotArea({ id: "one", primary: true, landmark: "tiles" });
    expect(() => registerSlotArea({ id: "one", primary: false, landmark: "area:one" })).toThrow(
      /already registered/,
    );
    expect(() => registerSlotArea({ id: "two", primary: true, landmark: "tiles" })).toThrow(
      /primary/,
    );
    expect(slotAreas().map((a) => a.id)).toEqual(["one"]);
  });

  it("lets a primary register again once the first unregisters", () => {
    registerSlotArea({ id: "one", primary: true, landmark: "tiles" })();
    expect(() => registerSlotArea({ id: "two", primary: true, landmark: "tiles" })).not.toThrow();
  });

  it("gives the primary area the team, a bound area its workspace, and any other none", () => {
    registerSlotArea({ id: "one", primary: true, landmark: "tiles" });
    registerSlotArea({ id: "two", primary: false, landmark: "area:two" });
    registerSlotArea({ id: "three", primary: false, landmark: "area:three" });
    useSlotAreas.setState({ bindings: { two: "ws-key" } });
    const state = useSlotAreas.getState();
    expect(areaScope(state, "one", TEAM)).toBe(TEAM);
    expect(areaScope(state, "two", TEAM)).toBe("ws-key");
    expect(areaScope(state, "three", TEAM)).toBeNull();
    expect(areaScope(state, "unregistered", TEAM)).toBeNull();
  });

  it("an unregister called twice leaves a re-registered area alone", () => {
    const unregister = registerSlotArea({ id: "one", primary: true, landmark: "tiles" });
    unregister();
    registerSlotArea({ id: "one", primary: true, landmark: "tiles" });
    unregister();
    expect(slotAreas().map((a) => a.id)).toEqual(["one"]);
  });
});
