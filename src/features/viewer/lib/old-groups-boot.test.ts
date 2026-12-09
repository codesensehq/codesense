// SPDX-License-Identifier: MIT
/**
 * The old workspace groups move into the tree when the window boots, with no Workspaces list
 * ever shown: they are read for one launch only, and the next save drops them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
const backend = vi.hoisted(() => ({ records: new Map<string, unknown>() }));
vi.mock("@/tauri/named-workspaces", () => ({
  tauriNamedWorkspaces: {
    list: async () => [...backend.records.values()].map((r) => structuredClone(r)),
    put: async (record: { id: string }) => void backend.records.set(record.id, record),
    delete: async (id: string) => void backend.records.delete(id),
  },
}));

import {
  loadLegacyGroups,
  resetLegacyGroupsForTests,
} from "@/features/workspaces-nav/lib/legacy-groups";
import { namedWorkspaceRows, resetNamedWorkspacesForTests } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { waitFor } from "@/test-utils";

import { bootNamedWorkspaces, resetNamedWorkspacesBootForTests } from "./named-workspaces-app";

const TEAM = "acme/ctx:core";
const IN_OTHER_REPO = "beta/ops:infra";
const saved = (id: string, name: string) => ({
  id,
  name,
  createdAtMs: 1,
  savedAtMs: 1,
  lastOpenedAtMs: 1,
  createdBy: "person",
  agents: [],
});

beforeEach(() => {
  backend.records = new Map([
    ["ws-one", saved("ws-one", "One")],
    ["ws-two", saved("ws-two", "Two")],
  ]);
  resetNamedWorkspacesForTests();
  resetNamedWorkspacesBootForTests();
  resetLegacyGroupsForTests();
  useViewerStore.setState({
    workspaceParentsByRepo: {},
    workspaceParentsMigrated: {},
    persistedStateRestored: false,
  });
});
afterEach(() => {
  resetLegacyGroupsForTests();
  useViewerStore.setState({ workspaceParentsByRepo: {}, workspaceParentsMigrated: {} });
});

describe("booting the window", () => {
  it("nests every team's old groups, in every repo, once the saved state is back", async () => {
    await bootNamedWorkspaces();
    loadLegacyGroups(
      {
        [TEAM]: [{ id: "g1", name: "Checkout", workspaceIds: ["ws-one"] }],
        [IN_OTHER_REPO]: [{ id: "g2", name: "Ops", workspaceIds: ["ws-two"] }],
      },
      true,
    );
    useViewerStore.setState({ persistedStateRestored: true });
    await waitFor(() =>
      expect(useViewerStore.getState().workspaceParentsMigrated).toEqual({
        [TEAM]: true,
        [IN_OTHER_REPO]: true,
      }),
    );
    const idOf = (name: string) => namedWorkspaceRows().find((r) => r.name === name)?.id;
    expect(useViewerStore.getState().workspaceParentsByRepo).toEqual({
      "acme/ctx": { "ws-one": idOf("Checkout") },
      "beta/ops": { "ws-two": idOf("Ops") },
    });
    // The saved workspaces were read first, so no group was made twice.
    expect(
      namedWorkspaceRows()
        .map((r) => r.name)
        .sort(),
    ).toEqual(["Checkout", "One", "Ops", "Two"]);
  });
});
