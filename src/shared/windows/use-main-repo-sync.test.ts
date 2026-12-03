// SPDX-License-Identifier: MIT
/** `main` tells the registry its context repo each time the active org changes to a slug. */
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import { windowSetRepo } from "@/tauri/commands";

import { useMainRepoSync } from "./use-main-repo-sync";

vi.mock("@/tauri/commands", () => ({
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  windowSetRepo: vi.fn(() => Promise.resolve(null)),
}));

describe("useMainRepoSync", () => {
  it("sends main's repo on mount and on each org change, and nothing for no org", () => {
    useOrgStore.setState({ activeOrgSlug: null, stateLoaded: false });
    renderHook(() => useMainRepoSync());
    expect(windowSetRepo).not.toHaveBeenCalled();

    act(() => useOrgStore.setState({ activeOrgSlug: "org-a" }));
    act(() => useOrgStore.setState({ activeOrgSlug: "org-b" }));
    expect(vi.mocked(windowSetRepo).mock.calls).toEqual([
      ["main", "org-a"],
      ["main", "org-b"],
    ]);
  });
});
