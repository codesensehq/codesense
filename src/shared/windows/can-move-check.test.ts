// SPDX-License-Identifier: MIT
import { invoke } from "@tauri-apps/api/core";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  answerCanMoveCheck,
  CAN_MOVE_CHECK_EVENT,
  useCanMoveCheckListener,
} from "./can-move-check";
import type { ItemKey } from "./item-key";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("./listen-scoped", () => ({
  listenScoped: vi.fn(
    async (event: string, _scope: string, handler: (e: { payload: unknown }) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
  ),
}));

const TEAM = "org:team";
const tab = (id: string): ItemKey => ({ kind: "tab", team: TEAM, id });
const tile = (id: string): ItemKey => ({ kind: "tile", team: TEAM, id });

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(invoke).mockReset();
  useViewerStore.setState({ editingDirtyPaths: {} });
});

describe("the owner's answer to the up-front move check", () => {
  it("refuses a dirty file and passes a clean one and a tile with no file", async () => {
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: ["a.md"] } });
    const ack = vi.fn().mockResolvedValue(true);
    await answerCanMoveCheck(
      { checkId: "ck-1", keys: [tab("a.md"), tab("b.md"), tile("shell-1")] },
      ack,
    );
    expect(ack).toHaveBeenCalledWith("ck-1", [
      { key: tab("a.md"), ok: false, reason: "dirty" },
      { key: tab("b.md"), ok: true },
      { key: tile("shell-1"), ok: true },
    ]);
  });

  it("refuses a doc tile whose file has an unsaved edit", async () => {
    useOrgStore.setState({
      orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [{ name: "docs" }] }] as never,
    });
    const plan: ItemKey = { kind: "tile", team: "acme:docs", id: "doc:acme:docs/pages/plan.md" };
    useViewerStore.setState({
      editingDirtyPaths: { "acme:docs": ["/home/me/work/acme/docs/content/pages/plan.md"] },
    });
    const ack = vi.fn().mockResolvedValue(true);
    await answerCanMoveCheck({ checkId: "ck-4", keys: [plan] }, ack);
    expect(ack).toHaveBeenCalledWith("ck-4", [{ key: plan, ok: false, reason: "dirty" }]);
  });

  it("answers clean for a one-item satellite's item, with fake timers never advanced", async () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockResolvedValue(true);
    renderHook(() => useCanMoveCheckListener());
    await vi.waitFor(() => expect(handlers.has(CAN_MOVE_CHECK_EVENT)).toBe(true));
    handlers.get(CAN_MOVE_CHECK_EVENT)!({ payload: { checkId: "ck-2", keys: [tab("c.md")] } });
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith("window_can_move_check_ack", {
      checkId: "ck-2",
      results: [{ key: tab("c.md"), ok: true }],
    });
  });

  it("logs and keeps going when the ack can't be sent", async () => {
    const ack = vi.fn().mockRejectedValue(new Error("gone"));
    await expect(
      answerCanMoveCheck({ checkId: "ck-3", keys: [tab("a.md")] }, ack),
    ).resolves.toBeUndefined();
  });
});
