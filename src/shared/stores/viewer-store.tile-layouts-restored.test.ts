// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeEach, vi } from "vitest";

const prefs = vi.hoisted(() => ({ read: vi.fn<() => Promise<unknown>>() }));

vi.mock("@/features/dashboard/lib/prefs-client", () => ({
  readPrefsState: () => prefs.read(),
  usePrefsStore: { getState: () => ({ principal: null, globalReady: false, ownedReady: false }) },
}));

// The restore promise is module-level: each case loads a fresh store.
async function launch() {
  vi.resetModules();
  const store = await import("./viewer-store");
  await store.useViewerStore.getState().loadPersistedState();
  const settled = await Promise.race([
    store.whenTileLayoutsRestored().then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 2000)),
  ]);
  return settled;
}

describe("whenTileLayoutsRestored at launch", () => {
  beforeEach(() => {
    prefs.read.mockReset();
  });

  it("settles once saved viewer state has been restored", async () => {
    prefs.read.mockResolvedValue({ viewer: {} });
    expect(await launch()).toBe(true);
  });

  it("settles when there is no saved viewer state", async () => {
    prefs.read.mockResolvedValue({});
    expect(await launch()).toBe(true);
  });

  it("settles when the saved state cannot be read", async () => {
    prefs.read.mockRejectedValue(new Error("unreadable"));
    expect(await launch()).toBe(true);
  });
});
