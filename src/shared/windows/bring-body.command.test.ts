// SPDX-License-Identifier: MIT
/**
 * Bring here, Go to window and the up-front check at the command boundary: a doc tile's key goes
 * with the tab item this window shows it through, so Rust finds the satellite that holds it by
 * that tab.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ calls: [] as [string, unknown][] }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: vi.fn(async (command: string, args: unknown) => {
    io.calls.push([command, args]);
    return command === "window_bring_item" ? { status: "committed" } : [];
  }),
}));

import { useOrgStore } from "@/shared/stores/org-store";

import { bringTileBody, canMoveBodies, focusTileBodyOwner } from "./bring-body";

const DOC = "doc:acme:docs/pages/plan.md";
const DOC_KEY = { kind: "tile", team: "acme:docs", id: DOC };
const TAB = { kind: "tab", team: "acme:docs", id: "/home/me/work/acme/docs/content/pages/plan.md" };

const sent = (command: string) => io.calls.filter(([c]) => c === command).map(([, a]) => a);

beforeEach(() => {
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [{ name: "docs" }] }] as never,
  });
});
afterEach(() => {
  io.calls.length = 0;
});

describe("a doc tile's key at the command boundary", () => {
  it("Bring here sends the tile's tab item", async () => {
    await bringTileBody(DOC);
    expect(sent("window_bring_item")).toEqual([{ key: DOC_KEY, tab: TAB }]);
  });

  it("Go to window sends the tile's tab item", async () => {
    focusTileBodyOwner(DOC);
    await Promise.resolve();
    expect(sent("window_focus_body_owner")).toEqual([{ key: DOC_KEY, tab: TAB }]);
  });

  it("the up-front check sends a tab item for each tile key and none for a tab", async () => {
    await canMoveBodies([DOC_KEY, TAB], "main");
    expect(sent("window_can_move_bodies")).toEqual([
      { keys: [DOC_KEY, TAB], tabs: [TAB, null], to: "main" },
    ]);
  });
});
