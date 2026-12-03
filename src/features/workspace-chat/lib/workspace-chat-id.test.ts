// SPDX-License-Identifier: MIT
import { expect, it } from "vitest";
import { chatIdForWorkspace } from "./workspace-chat-id";

const BASE_WORKSPACE = {
  id: "story:ws-1",
  kind: "story" as const,
  cwd: "/tmp/w",
  status: "ready" as const,
};

it("uses the bound room id for story, generic and remote workspaces", () => {
  expect(chatIdForWorkspace({ ...BASE_WORKSPACE, id: "sv-x-fix-login", storyId: "SV-X" })).toBe(
    "story:SV-X",
  );
  expect(chatIdForWorkspace({ ...BASE_WORKSPACE, kind: "generic", id: "generic:/tmp/w" })).toBe(
    "generic:/tmp/w",
  );
  expect(
    chatIdForWorkspace({
      ...BASE_WORKSPACE,
      kind: "generic",
      id: "story:SV-X",
      location: { kind: "machine", machineId: "box", requestId: "request" },
    }),
  ).toBe("remote:story:SV-X");
});

it("keys a context worktree's room by its folder, as its tab's binding does", () => {
  expect(
    chatIdForWorkspace({
      ...BASE_WORKSPACE,
      kind: "context",
      id: "cw_one",
      contextWorktreeId: "cw_one",
      cwd: "/wt/one",
    }),
  ).toBe("generic:/wt/one");
});

it("keys an epic's or a context worktree's room by its folder even when it carries a story", () => {
  for (const kind of ["epic", "context"] as const) {
    expect(
      chatIdForWorkspace({ ...BASE_WORKSPACE, kind, id: "w", storyId: "EX-1", cwd: "/wt/one" }),
    ).toBe("generic:/wt/one");
  }
});

it("keys a named workspace's room by its id, not its folder", () => {
  expect(chatIdForWorkspace({ ...BASE_WORKSPACE, kind: "named", id: "ws:alpha" })).toBe("ws:alpha");
  expect(chatIdForWorkspace({ ...BASE_WORKSPACE, kind: "root", id: "root" })).toBeNull();
});
