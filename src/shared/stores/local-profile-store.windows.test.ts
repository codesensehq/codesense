// SPDX-License-Identifier: MIT
/**
 * The profile switch with satellites open: only `main` starts one. `main` first takes every
 * satellite's items back (`window_return_all`), applies them and its slice, then flushes and
 * switches. A satellite holding an unsaved edit, or one not answering, stops the switch with
 * nothing flushed or switched; a failure after the return lifts the freeze and does not reload.
 * `main`'s flush confirms the returned items under the old profile before the native switch.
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
  calls: [] as { command: string; args?: Record<string, unknown> }[],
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
  mocks.calls = [];
  mocks.invoke
    .mockReset()
    .mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      mocks.order.push(command);
      mocks.calls.push({ command, args });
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
  return loaded();
}

async function loaded() {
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

  it("a second select while the first loads its windows step starts no second switch", async () => {
    const s = await store();
    await Promise.all([s.getState().select("84"), s.getState().select("84")]);
    expect(mocks.order.filter((c) => c === "window_return_all")).toHaveLength(1);
    expect(mocks.order.filter((c) => c === "select_local_profile")).toHaveLength(1);
    expect(info).not.toHaveBeenCalled();
  });

  it("a throw applying the returned items lifts the freeze and does not reload", async () => {
    mocks.applyOwnerMap.mockImplementation(() => {
      mocks.order.push("applyOwnerMap");
      throw new Error("owners not applied");
    });
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual([
      "window_return_all",
      "applyOwnerMap",
      "window_unfreeze_membership",
    ]);
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(s.getState().error).toContain("owners not applied");
    expect(s.getState().busy).toBe(false);
  });

  it("a gone refusal, which comes after the return, lifts the freeze", async () => {
    replies.window_return_all = () => {
      throw { reason: "gone", label: null };
    };
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual(["window_return_all", "window_unfreeze_membership"]);
    expect(info).toHaveBeenCalledWith("Windows are changing; try again");
    expect(mocks.flushProfileState).not.toHaveBeenCalled();
    expect(s.getState().busy).toBe(false);
  });

  it("a satellite mid-close stops the switch and says a window is closing", async () => {
    replies.window_return_all = () => {
      throw { reason: "busy", label: "pane-2" };
    };
    const s = await store();
    await s.getState().select("84");
    expect(mocks.order).toEqual(["window_return_all"]);
    expect(info).toHaveBeenCalledWith("A window is closing; try again");
    expect(s.getState().busy).toBe(false);
  });
});

describe("the flush's confirm across a switch", () => {
  /** `main`'s flush saves the returned items and confirms their seqs, as the viewer's save does. */
  async function confirmingFlush() {
    const { confirmMainFlush, markSeqApplied, takeAppliedSeqs } =
      await import("@/shared/windows/boot-return");
    mocks.applyReturnedItems.mockImplementation(({ seqs }: { seqs: number[] }) => {
      mocks.order.push("applyReturnedItems");
      for (const seq of seqs) markSeqApplied(seq);
    });
    mocks.flushProfileState.mockImplementation(async () => {
      mocks.order.push("flushProfileState");
      await confirmMainFlush(takeAppliedSeqs());
    });
  }

  const switchCalls = () =>
    mocks.calls.filter((c) =>
      ["window_return_all", "window_confirm_main_flush", "select_local_profile"].includes(
        c.command,
      ),
    );

  it("confirms the returned seqs under the old profile after the return and before the switch", async () => {
    const s = await store();
    await confirmingFlush();
    await s.getState().select("84");
    expect(switchCalls()).toEqual([
      { command: "window_return_all", args: undefined },
      { command: "window_confirm_main_flush", args: { seqs: [7], expectedPrincipal: "42" } },
      { command: "select_local_profile", args: { principal: "84", displayName: undefined } },
    ]);
  });

  it("a switch and back confirms each return under the profile it left", async () => {
    const s = await store();
    await confirmingFlush();
    await s.getState().select("84");
    expect(mocks.reload).toHaveBeenCalledTimes(1);

    // The reload: a new renderer for 84, whose satellites hold another item.
    vi.resetModules();
    replies.local_profile_status = { ...status, active: other };
    replies.window_return_all = { ...returned, seqs: [9] };
    replies.select_local_profile = status;
    const back = await loaded();
    await confirmingFlush();
    mocks.calls = [];
    await back.getState().select("42");
    expect(switchCalls()).toEqual([
      { command: "window_return_all", args: undefined },
      { command: "window_confirm_main_flush", args: { seqs: [9], expectedPrincipal: "84" } },
      { command: "select_local_profile", args: { principal: "42", displayName: undefined } },
    ]);
    expect(mocks.reload).toHaveBeenCalledTimes(2);
  });
});
