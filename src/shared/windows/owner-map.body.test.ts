// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { itemKeyForTab, type ItemKey } from "./item-key";
import { applyOwnerMap, bodyHolder, ownerOfBody, resetOwnerMapForTests } from "./owner-map";
import { rewriteTeamSegment } from "./team-rekey";

interface Fixture {
  teams: Record<string, string>;
  tabs: Record<string, { team: string; path: string }>;
  rows: { name: string; tile: string; owners: Record<string, string>; owner: string }[];
}

const fixture: Fixture = JSON.parse(
  readFileSync(
    resolve(__dirname, "../../../src-tauri/src/windows/fixtures/body-owners.json"),
    "utf8",
  ),
);

const facts = {
  teams: new Map(Object.entries(fixture.teams)),
  tabOf(tile: string): ItemKey | null {
    const tab = fixture.tabs[tile];
    return tab ? itemKeyForTab(tab.team, { path: tab.path }) : null;
  },
};

afterEach(() => resetOwnerMapForTests());

describe("ownerOfBody (shared fixture with Rust)", () => {
  it.each(fixture.rows.map((r) => [r.name, r] as const))("%s", (_, r) => {
    applyOwnerMap(r.owners);
    expect(ownerOfBody(r.tile, facts)).toBe(r.owner);
  });

  it("names the key that holds the body, the tile's own when nobody holds it", () => {
    applyOwnerMap({});
    expect(bodyHolder("agent:acme:core/dev", facts)).toEqual({
      kind: "tile",
      team: "acme:core",
      id: "agent:acme:core/dev",
    });
    expect(bodyHolder("tab_unknown", facts)).toBeNull();
  });

  it("still finds a renamed team's tile in its satellite", () => {
    // The registry rekeys its key as `ItemKey::rekeyed_team` does; the tile's id follows.
    const before = "agent:acme:core/dev";
    const after = rewriteTeamSegment(before, "core", "main");
    expect(after).toBe("agent:acme:main/dev");
    applyOwnerMap({ [JSON.stringify(["tile", "acme:main", after])]: "pane-2" });
    expect(ownerOfBody(after, facts)).toBe("pane-2");
    expect(ownerOfBody(before, facts)).toBe("main");
  });
});
