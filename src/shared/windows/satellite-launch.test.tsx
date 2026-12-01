// SPDX-License-Identifier: MIT
/**
 * A dashboard in a satellite registers no launch controller: launching opens workspaces and
 * approves worktree setup in `main`'s stores, so the bridge's launch verbs fail closed there
 * and write nothing. `main` (the control) registers one.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ main: false }));
const invoked = vi.hoisted(() => [] as string[]);

vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => host.main,
}));
vi.mock("@tauri-apps/api/core", async (importActual) => ({
  ...(await importActual<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async (command: string) => {
    invoked.push(command);
    return undefined;
  }),
}));

import { useRegisterDashboardLaunchController } from "@/features/dashboard/components/dashboard-launch-controller";
import { runBridgeCommand } from "@/features/dashboard/components/html-bridge";

beforeEach(() => {
  host.main = false;
  invoked.length = 0;
});

describe("a dashboard's launch verbs in a satellite", () => {
  it("register no controller, fail closed, and write nothing", async () => {
    const { result, unmount } = renderHook(() =>
      useRegisterDashboardLaunchController("/a.html", true),
    );
    expect(result.current).toBeNull();
    await expect(
      runBridgeCommand(
        "openWorkspace",
        { target: { kind: "story", storyId: "release" } },
        { docPath: "/a.html", controller: result.current },
      ),
    ).rejects.toThrow(/unavailable/);
    unmount();
    expect(
      invoked.filter(
        (command) => command === "save_app_state" || command === "patch_app_state_keys",
      ),
    ).toEqual([]);
  });

  it("main registers one (control)", () => {
    host.main = true;
    const { result, unmount } = renderHook(() =>
      useRegisterDashboardLaunchController("/a.html", true),
    );
    expect(result.current).not.toBeNull();
    unmount();
  });
});
