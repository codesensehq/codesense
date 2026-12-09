// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import {
  createNamedWorkspace,
  namedWorkspaceRows,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { loadLegacyGroups, resetLegacyGroupsForTests } from "./legacy-groups";
import {
  migrateAllWorkspaceGroups,
  migrateWorkspaceGroups,
  moveWorkspace,
  parentMapOf,
  removeFromTree,
} from "./workspace-placement";

const TEAM = "acme/ctx:core";
const OTHER_TEAM = "acme/ctx:web";

async function named(name: string): Promise<string> {
  const id = createNamedWorkspace({ name, createdBy: "person" });
  return id;
}

beforeEach(() => {
  resetNamedWorkspacesForTests();
  resetLegacyGroupsForTests();
  useViewerStore.setState({
    workspaceParentsByRepo: {},
    workspaceParentsMigrated: {},
    workspaceDrillByRepo: {},
    workspaces: {},
  });
});

describe("moveWorkspace", () => {
  it("nests, un-nests, and shares the tree across the repo's teams", async () => {
    const [a, b] = [await named("A"), await named("B")];
    expect(moveWorkspace(TEAM, b, a)).toMatchObject({ ok: true });
    expect(parentMapOf(OTHER_TEAM)).toEqual({ [b]: a });
    expect(moveWorkspace(TEAM, b, null)).toMatchObject({ ok: true });
    expect(parentMapOf(TEAM)).toEqual({});
  });

  it("refuses a cycle and an unknown workspace, and changes nothing", async () => {
    const [a, b] = [await named("A"), await named("B")];
    moveWorkspace(TEAM, b, a);
    expect(moveWorkspace(TEAM, a, b)).toMatchObject({ ok: false });
    expect(moveWorkspace(TEAM, a, a)).toMatchObject({ ok: false });
    expect(moveWorkspace(TEAM, "ws:ghost", a)).toMatchObject({ ok: false });
    expect(parentMapOf(TEAM)).toEqual({ [b]: a });
  });

  it("nests an open story workspace the strip holds, which has no named record", () => {
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [{ id: "story:S-1", kind: "story", cwd: "/wt", status: "ready" }],
      } as never,
    });
    return named("Project").then((p) => {
      expect(moveWorkspace(TEAM, "story:S-1", p)).toMatchObject({ ok: true });
      expect(parentMapOf(TEAM)).toEqual({ "story:S-1": p });
    });
  });
});

describe("removeFromTree", () => {
  it("moves the children up to the parent's parent", async () => {
    const [a, b, c] = [await named("A"), await named("B"), await named("C")];
    moveWorkspace(TEAM, b, a);
    moveWorkspace(TEAM, c, b);
    removeFromTree(TEAM, b);
    expect(parentMapOf(TEAM)).toEqual({ [c]: a });
  });
});

describe("migrateWorkspaceGroups", () => {
  const groups = (...ids: string[]) => [{ id: "g1", name: "Checkout", workspaceIds: ids }];
  const migrated = () => useViewerStore.getState().workspaceParentsMigrated;

  it("makes a closed, saved workspace per group with its name and members, and flags the team", async () => {
    const [m1, m2] = [await named("One"), await named("Two")];
    loadLegacyGroups({ [TEAM]: groups(m1, m2) });
    await migrateWorkspaceGroups(TEAM);
    const parent = namedWorkspaceRows().find((r) => r.name === "Checkout")!;
    expect(parent).toMatchObject({ open: false });
    expect(parentMapOf(TEAM)).toEqual({ [m1]: parent.id, [m2]: parent.id });
    expect(migrated()).toEqual({ [TEAM]: true });
  });

  it("runs once: a second call makes nothing", async () => {
    const m1 = await named("One");
    loadLegacyGroups({ [TEAM]: groups(m1) });
    await migrateWorkspaceGroups(TEAM);
    const count = namedWorkspaceRows().length;
    await migrateWorkspaceGroups(TEAM);
    expect(namedWorkspaceRows()).toHaveLength(count);
  });

  it("names a second team's clashing group after the team", async () => {
    const [m1, m2] = [await named("One"), await named("Two")];
    loadLegacyGroups({ [TEAM]: groups(m1), [OTHER_TEAM]: groups(m2) });
    await migrateWorkspaceGroups(TEAM);
    expect(namedWorkspaceRows().map((r) => r.name)).toEqual(
      expect.arrayContaining(["Checkout", "Checkout (web)"]),
    );
    expect(migrated()).toEqual({ [TEAM]: true, [OTHER_TEAM]: true });
  });

  it("flags no team before its groups were read", async () => {
    await migrateWorkspaceGroups(TEAM);
    expect(migrated()).toEqual({});
  });

  it("flags a team with no groups once the saved state was read, and makes nothing", async () => {
    const m1 = await named("One");
    loadLegacyGroups({}, true);
    await migrateWorkspaceGroups(TEAM);
    expect(migrated()).toEqual({ [TEAM]: true });
    expect(namedWorkspaceRows().map((r) => r.id)).toEqual([m1]);
    expect(parentMapOf(TEAM)).toEqual({});
  });

  it("treats a flag an older version set for the whole repo as done for its every team", async () => {
    // The person deleted the parent the older version made: it is not made again.
    const m1 = await named("One");
    useViewerStore.setState({ workspaceParentsMigrated: { "acme/ctx": true } });
    loadLegacyGroups({ [TEAM]: groups(m1), [OTHER_TEAM]: groups(m1) }, true);
    await migrateWorkspaceGroups(TEAM);
    await migrateAllWorkspaceGroups();
    expect(namedWorkspaceRows().map((r) => r.name)).toEqual(["One"]);
    expect(parentMapOf(TEAM)).toEqual({});
    expect(migrated()).toEqual({ "acme/ctx": true });
  });

  it("serializes concurrent runs of a repo, so a group is made once", async () => {
    const m1 = await named("One");
    loadLegacyGroups({ [TEAM]: groups(m1) });
    await Promise.all([migrateWorkspaceGroups(TEAM), migrateWorkspaceGroups(OTHER_TEAM)]);
    expect(namedWorkspaceRows().filter((r) => r.name === "Checkout")).toHaveLength(1);
  });
});

describe("migrateAllWorkspaceGroups", () => {
  const migrated = () => useViewerStore.getState().workspaceParentsMigrated;
  const IN_OTHER_REPO = "beta/ops:infra";

  it("moves every read team's groups with no Workspaces list shown, in every repo", async () => {
    const [m1, m2, m3] = [await named("One"), await named("Two"), await named("Three")];
    loadLegacyGroups(
      {
        [TEAM]: [{ id: "g1", name: "Checkout", workspaceIds: [m1] }],
        [OTHER_TEAM]: [{ id: "g2", name: "Research", workspaceIds: [m2] }],
        [IN_OTHER_REPO]: [{ id: "g3", name: "Ops", workspaceIds: [m3] }],
      },
      true,
    );
    await migrateAllWorkspaceGroups();
    const idOf = (name: string) => namedWorkspaceRows().find((r) => r.name === name)?.id;
    expect(parentMapOf(TEAM)).toEqual({ [m1]: idOf("Checkout"), [m2]: idOf("Research") });
    expect(parentMapOf(IN_OTHER_REPO)).toEqual({ [m3]: idOf("Ops") });
    expect(migrated()).toEqual({ [TEAM]: true, [OTHER_TEAM]: true, [IN_OTHER_REPO]: true });
  });

  it("does nothing before the old groups were read, and runs once after", async () => {
    const m1 = await named("One");
    await migrateAllWorkspaceGroups();
    expect(migrated()).toEqual({});
    loadLegacyGroups({ [TEAM]: [{ id: "g1", name: "Checkout", workspaceIds: [m1] }] }, true);
    await migrateAllWorkspaceGroups();
    await migrateAllWorkspaceGroups();
    expect(namedWorkspaceRows().filter((r) => r.name === "Checkout")).toHaveLength(1);
  });
});

describe("the list's drill", () => {
  it("is kept per repo, replaced by a new drill, and cleared with null", () => {
    const { setWorkspaceDrill } = useViewerStore.getState();
    setWorkspaceDrill("acme/ctx", "ws-1");
    setWorkspaceDrill("other/ctx", "ws-9");
    setWorkspaceDrill("acme/ctx", "ws-2");
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({
      "acme/ctx": "ws-2",
      "other/ctx": "ws-9",
    });
    setWorkspaceDrill("acme/ctx", null);
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({ "other/ctx": "ws-9" });
  });
});
