// SPDX-License-Identifier: MIT
/** A satellite's org store follows its window's repo and never saves the `org` block. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { patchAppState } from "@/shared/lib/app-state-write";
import type { Org } from "@/shared/types/domain";

import { markSatelliteOrgStore, useOrgStore } from "./org-store";

vi.mock("@/shared/lib/app-state-write", () => ({
  patchAppState: vi.fn(() => Promise.resolve()),
  serializeAppStateWrite: (write: () => Promise<void>) => write(),
}));

vi.mock("@/tauri/commands", () => ({
  loadAppState: vi.fn(() => Promise.resolve("{}")),
}));

const ORGS = ["org-a", "org-b"].map((slug) => ({ slug, teams: [] }) as unknown as Org);

describe("a satellite's org store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useOrgStore.setState({
      orgs: ORGS,
      activeOrgSlug: "org-a",
      activeTeamName: null,
      stateLoaded: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves an org change before it is marked, and none after", async () => {
    useOrgStore.getState().setActiveOrg("org-b");
    await vi.advanceTimersByTimeAsync(350);
    expect(patchAppState).toHaveBeenCalledTimes(1);

    markSatelliteOrgStore();
    useOrgStore.getState().setActiveOrg("org-a");
    await vi.advanceTimersByTimeAsync(350);
    expect(useOrgStore.getState().activeOrgSlug).toBe("org-a");
    expect(patchAppState).toHaveBeenCalledTimes(1);
  });
});
