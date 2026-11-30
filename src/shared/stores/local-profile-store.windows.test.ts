// SPDX-License-Identifier: MIT
/**
 * The profile switch with satellites open: only `main` starts one. `main` first takes every
 * satellite's items back (`window_return_all`), applies them and its slice, then flushes and
 * switches. A satellite holding an unsaved edit, or one not answering, stops the switch with
 * nothing flushed or switched; a failure after the return lifts the freeze and does not reload.
 */
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  main: true,
  invoke: vi.fn(),
  reload: vi.fn(),
  flushProfileState: vi.fn(),
  applyOwnerMap: vi.fn(),
  applyReturnedItems: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/shared/lib/flush-profile-state", () => ({
  flushProfileState: mocks.flushProfileState,
}));
vi.mock("@/shared/lib/private-terminal-authority", () => ({
  listenForPrivateAuthorityRetirement: () => Promise.resolve(),
  observePrivateAuthority: vi.fn(),
}));
vi.mock("@/shared/lib/current-window", () => ({
  MAIN_WINDOW_LABEL: "main",
  isMainWindow: () => mocks.main,
  currentWindowLabel: () => (mocks.main ? "main" : "pane-1"),
}));
vi.mock("@/shared/windows/owner-map", () => ({ applyOwnerMap: mocks.applyOwnerMap }));
vi.mock("@/shared/windows/items-returned", () => ({
  applyReturnedItems: mocks.applyReturnedItems,
}));

const info = vi.spyOn(toast, "info").mockImplementation(() => "");
const error = vi.spyOn(toast, "error").mockImplementation(() => "");

const profile = { principal: "42", displayName: "Local 42", machineOwner: null };
const other = { principal: "84", displayName: "Local 84", machineOwner: null };
const status = { active: profile, profiles: [profile, other], privateAuthority: null };
const A = { kind: "tab", team: "acme:docs", id: "a.md" };
const returned = {
  items: [A],
  seqs: [7],
  mainSlice: { label: "main", items: [A], owners: {} },
};

type Reply = unknown | Error | (() => unknown);
let replies: Record<string, Reply>;

beforeEach(() => {
  vi.resetModules();
  mocks.order = [];
  mocks.main = true;
  replies = {
    local_profile_status: status,
    window_return_all: returned,
    select_local_profile: { ...status, active: other },
    window_unfreeze_membership: null,
    window_show_main: null,
  };
  mocks.invoke.mockReset().mockImplementation(async (command: string) => {
    mocks.order.push(command);
    const reply = replies[command];
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return (reply as () => unknown)();
    return reply;
  });
  mocks.reload.mockReset().mockImplementation(() => mocks.order.push("reload"));
  mocks.flushProfileState.mockReset().mockImplementation(async () => {
    mocks.order.push("flushProfileState");
  });
  mocks.applyOwnerMap.mockReset().mockImplementation(() => mocks.order.push("applyOwnerMap"));
  mocks.applyReturnedItems
    .mockReset()
    .mockImplementation(() => mocks.order.push("applyReturnedItems"));
  info.mockClear();
  error.mockClear();
  vi.stubGlobal("window", { location: { reload: mocks.reload } });
});

afterEach(() => vi.unstubAllGlobals());

async function store(active = true) {
  if (!active) replies.local_profile_status = { ...status, active: null };
  const { useLocalProfileStore } = await import("./local-profile-store");
  await useLocalProfileStore.getState().initialize();
  mocks.order = [];
  return useLocalProfileStore;
}

describe("the profile switch with satellites", () => {
  it("with no active profile skips the return and switches", async () => {
    const s = await store(false);
    await s.getState().select("84");
    expect(mocks.order).toEqual(["select_local_profile", "reload"]);
  });

  it("returns the satellites' items, applies them, then flushes and switches", async () => {
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual([
      "window_return_all",
      "applyOwnerMap",
      "applyReturnedItems",
      "flushProfileState",
      "select_local_profile",
      "reload",
    ]);
    expect(mocks.applyOwnerMap).toHaveBeenCalledWith({});
    expect(mocks.applyReturnedItems).toHaveBeenCalledWith({
      items: [A],
      seqs: [7],
      reason: "profile_switch",
    });
  });

  it("a dirty satellite stops the switch with nothing flushed or switched", async () => {
    replies.window_return_all = () => {
      throw { reason: "dirty", label: "pane-2" };
    };
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual(["window_return_all"]);
    expect(info).toHaveBeenCalledWith(expect.stringContaining("Finish or discard your edit first"));
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(s.getState().busy).toBe(false);
  });

  it("a satellite not answering stops the switch and says to try again", async () => {
    replies.window_return_all = () => {
      throw { reason: "unresponsive", label: "pane-2" };
    };
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual(["window_return_all"]);
    expect(info).toHaveBeenCalledWith("A window is not responding; try again");
    expect(mocks.flushProfileState).not.toHaveBeenCalled();
    expect(s.getState().busy).toBe(false);
  });

  it("a satellite's select only shows main", async () => {
    const s = await store();
    mocks.main = false;
    await s.getState().select("84");
    expect(mocks.order).toEqual(["window_show_main"]);
    expect(info).toHaveBeenCalledWith("Switch profiles from the main window");
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it("a failed flush after the return lifts the freeze and does not reload", async () => {
    mocks.flushProfileState.mockImplementation(async () => {
      mocks.order.push("flushProfileState");
      throw new Error("flush failed");
    });
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual([
      "window_return_all",
      "applyOwnerMap",
      "applyReturnedItems",
      "flushProfileState",
      "window_unfreeze_membership",
    ]);
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(s.getState().error).toContain("flush failed");
  });

  it("a failed native selection after the return lifts the freeze and does not reload", async () => {
    replies.select_local_profile = new Error("profile file unavailable");
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order.slice(-2)).toEqual(["select_local_profile", "window_unfreeze_membership"]);
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(s.getState().error).toContain("profile file unavailable");
  });
});
