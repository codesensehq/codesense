// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  applyGroupMigration,
  planGroupMigration,
  repoKeyOf,
  type MigratingGroup,
} from "./workspace-group-migration";
import type { ParentMap } from "./workspace-parents";

const group = (id: string, name: string, ...workspaceIds: string[]): MigratingGroup => ({
  id,
  name,
  workspaceIds,
});

async function run(
  groupsByTeam: Record<string, MigratingGroup[]>,
  parents: ParentMap = {},
  named: { id: string; name: string }[] = [],
) {
  const made: { id: string; name: string }[] = [];
  const steps = planGroupMigration({ repoKey: "acme/ctx", groupsByTeam, parents, named });
  const out = await applyGroupMigration(steps, parents, async (name) => {
    const id = `ws:${made.length + 1}`;
    made.push({ id, name });
    return id;
  });
  return { steps, out, made };
}

describe("group migration", () => {
  it("keys a team by its context repo", () => {
    expect(repoKeyOf("acme/ctx:core")).toBe("acme/ctx");
  });

  it("makes each group a workspace and puts every member under it", async () => {
    const { out, made } = await run({
      "acme/ctx:core": [group("g1", "Checkout", "s1", "s2"), group("g2", "Search", "s3")],
    });
    expect(made.map((m) => m.name)).toEqual(["Checkout", "Search"]);
    expect(out).toEqual({ s1: "ws:1", s2: "ws:1", s3: "ws:2" });
  });

  it("is idempotent: a second run makes nothing and changes nothing", async () => {
    const groups = { "acme/ctx:core": [group("g1", "Checkout", "s1", "s2")] };
    const first = await run(groups);
    const second = await run(groups, first.out, first.made);
    expect(second.steps).toEqual([]);
    expect(second.made).toEqual([]);
    expect(second.out).toEqual(first.out);
  });

  it("picks an interrupted run up without making a second parent", async () => {
    const groups = { "acme/ctx:core": [group("g1", "Checkout", "s1", "s2")] };
    const { steps } = await run(groups, { s1: "ws:9" }, [{ id: "ws:9", name: "Checkout" }]);
    expect(steps).toEqual([
      expect.objectContaining({ name: "Checkout", memberIds: ["s2"], reuseId: "ws:9" }),
    ]);
  });

  it("names the second team's clashing group after its team", async () => {
    const { made, out } = await run({
      "acme/ctx:core": [group("g1", "Checkout", "a1")],
      "acme/ctx:web": [group("g2", "checkout", "b1")],
    });
    expect(made.map((m) => m.name)).toEqual(["Checkout", "checkout (web)"]);
    expect(out).toEqual({ a1: "ws:1", b1: "ws:2" });
  });

  it("leaves other repos' groups, and members the person already placed, alone", async () => {
    const { steps, out } = await run(
      {
        "acme/ctx:core": [group("g1", "Checkout", "s1", "s2")],
        "other/ctx:core": [group("g9", "Elsewhere", "x1")],
      },
      { s1: "ws:keep" },
    );
    expect(steps).toHaveLength(1);
    expect(out).toEqual({ s1: "ws:keep", s2: "ws:1" });
  });

  it("keeps a member two groups claim under the first one, and loses none", async () => {
    const { out } = await run({
      "acme/ctx:core": [group("g1", "A", "s1", "s2")],
      "acme/ctx:web": [group("g2", "B", "s2", "s3")],
    });
    expect(Object.keys(out).sort()).toEqual(["s1", "s2", "s3"]);
    expect(out.s2).toBe("ws:1");
  });

  it("skips empty groups", async () => {
    const { made } = await run({ "acme/ctx:core": [group("g1", "Empty")] });
    expect(made).toEqual([]);
  });
});
