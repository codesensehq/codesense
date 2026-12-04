// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";

import { isRoomId } from "@/shared/tiling/tile-ref-grammar";
import {
  createNamedWorkspace,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";

import { FOREMAN_WORKSPACE_ID, isForemanWorkspaceId } from "./foreman-workspace";

afterEach(() => resetNamedWorkspacesForTests());

describe("the Foreman workspace's id", () => {
  it("is a named workspace's room, so its chat and tiles address it like any other", () => {
    expect(isRoomId(FOREMAN_WORKSPACE_ID)).toBe(true);
  });

  it("is never what a named workspace is given, whatever its name", () => {
    const names = [
      "Foreman",
      "foreman home",
      "Foreman--Home",
      "foreman - - home",
      "FOREMAN__HOME",
      "foreman—home",
      " foreman  home ",
      FOREMAN_WORKSPACE_ID,
      FOREMAN_WORKSPACE_ID.slice("ws:".length),
    ];
    for (const name of names) {
      const id = createNamedWorkspace({ name, createdBy: "person" });
      expect(isForemanWorkspaceId(id)).toBe(false);
    }
  });

  it("alone marks the Foreman workspace", () => {
    expect(isForemanWorkspaceId(FOREMAN_WORKSPACE_ID)).toBe(true);
    for (const id of ["ws:foreman", "ws:foreman-home", undefined, null, ""]) {
      expect(isForemanWorkspaceId(id)).toBe(false);
    }
  });
});
