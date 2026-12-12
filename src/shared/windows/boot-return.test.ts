// SPDX-License-Identifier: MIT
/** `main` reports its saved state applied once the load settles, and shows the notices once. */
import "@/test/prefs-state-fixture";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowGetSlice: vi.fn().mockRejectedValue(new Error("no registry")),
  windowMainStateApplied: vi.fn(),
  windowReady: vi.fn().mockResolvedValue(undefined),
  windowConfirmMainFlush: vi.fn().mockResolvedValue(undefined),
  windowReturning: vi.fn().mockResolvedValue([]),
}));

import { logger } from "@/shared/lib/logger";
import { useOrgStore } from "@/shared/stores/org-store";
import { flushViewerForProfileSwitch, useViewerStore } from "@/shared/stores/viewer-store";
import {
  loadAppState,
  saveAppState,
  windowConfirmMainFlush,
  windowGetSlice,
  windowMainStateApplied,
  windowReady,
  windowReturning,
} from "@/tauri/commands";

import {
  markSeqApplied,
  reportMainStateApplied,
  resetBootReturnForTests,
  takeAppliedSeqs,
} from "./boot-return";
import { canonicalItemKey, itemKeyForTab, type ItemKey } from "./item-key";
import {
  applyReturnedItems,
  receiveItemsReturned,
  resetWaitingItemsForTests,
} from "./items-returned";
import { resetOwnerMapForTests } from "./owner-map";
import { createSliceHolder, startRegistryClient } from "./registry-client";

const applied = vi.mocked(windowMainStateApplied);
const notices = vi.spyOn(toast, "info").mockImplementation(() => "");
const warns = vi.spyOn(logger, "warn").mockImplementation(() => {});
vi.spyOn(logger, "error").mockImplementation(() => {});

/** `App`'s viewer-restore order: the load, then the report. */
const boot = () =>
  useViewerStore
    .getState()
    .loadPersistedState()
    .then(() => reportMainStateApplied());

beforeEach(() => {
  applied.mockReset().mockResolvedValue({ notices: [] });
  notices.mockClear();
  warns.mockClear();
  vi.mocked(windowReady).mockClear();
  resetBootReturnForTests();
});

describe("reportMainStateApplied", () => {
  it("is called once, after the load applies", async () => {
    const order: string[] = [];
    vi.mocked(loadAppState).mockImplementationOnce(async () => {
      order.push("load");
      return "{}";
    });
    applied.mockImplementationOnce(async () => {
      order.push("applied");
      return { notices: [] };
    });
    await boot();
    expect(order).toEqual(["load", "applied"]);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("is called once even after a failed load", async () => {
    vi.mocked(loadAppState).mockRejectedValueOnce(new Error("no prefs"));
    await boot();
    expect(useViewerStore.getState().stateLoaded).toBe(true);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("toasts each notice once", async () => {
    applied.mockResolvedValue({ notices: ["Saved windows couldn't be read.", "Gone: a.md"] });
    await boot();
    expect(notices.mock.calls.map(([text]) => text)).toEqual([
      "Saved windows couldn't be read.",
      "Gone: a.md",
    ]);
  });

  it("logs a failed report and shows nothing", async () => {
    applied.mockRejectedValue(new Error("refused"));
    await reportMainStateApplied();
    expect(notices).not.toHaveBeenCalled();
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("refused"));
  });

  it("main's window_ready path reports nothing: only the applied report does", async () => {
    vi.mocked(windowGetSlice).mockResolvedValueOnce({
      label: "main",
      kind: "main",
      number: 1,
      version: 1,
      layoutRef: null,
      items: [],
      pending: false,
    });
    const off = await startRegistryClient(
      {
        label: "main",
        listen: async () => () => {},
        getSlice: windowGetSlice,
        ready: windowReady,
      },
      createSliceHolder(() => {}),
    );
    off();
    expect(windowReady).toHaveBeenCalledTimes(1);
    expect(applied).not.toHaveBeenCalled();
    expect(notices).not.toHaveBeenCalled();
  });
});

describe("main's save confirms the returned items it applied", () => {
  const confirm = vi.mocked(windowConfirmMainFlush);
  const save = vi.mocked(saveAppState);
  const flush = () => useViewerStore.getState().flushPersist();

  beforeEach(async () => {
    await boot();
    await flush();
    confirm.mockReset().mockResolvedValue(undefined);
    save.mockReset().mockResolvedValue(undefined);
  });

  it("a flush confirms the seqs applied before it, after the save", async () => {
    const order: string[] = [];
    save.mockImplementationOnce(async () => void order.push("save"));
    confirm.mockImplementationOnce(async () => void order.push("confirm"));
    markSeqApplied(7);
    markSeqApplied(9);
    await flush();
    expect(order).toEqual(["save", "confirm"]);
    expect(confirm.mock.calls).toEqual([[[7, 9]]]);
  });

  it("an item still opening is not in that flush's confirm", async () => {
    // 8 opens while the save holding 7 is on its way to disk: the next save confirms it.
    save.mockImplementationOnce(async () => markSeqApplied(8));
    markSeqApplied(7);
    await flush();
    expect(confirm.mock.calls).toEqual([[[7]]]);
    await flush();
    expect(confirm.mock.calls).toEqual([[[7]], [[8]]]);
  });

  it("a null seq is never confirmed, and nothing to confirm sends nothing", async () => {
    markSeqApplied(null);
    await flush();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("a confirmed seq is not confirmed again", async () => {
    markSeqApplied(7);
    await flush();
    await flush();
    expect(confirm.mock.calls).toEqual([[[7]]]);
  });

  it("the debounce timer's save confirms", async () => {
    markSeqApplied(4);
    useViewerStore.getState().persistState();
    await vi.waitFor(() => expect(confirm.mock.calls).toEqual([[[4]]]), { timeout: 2000 });
  });

  it("the profile switch's strict flush confirms", async () => {
    markSeqApplied(5);
    await flushViewerForProfileSwitch();
    expect(confirm.mock.calls).toEqual([[[5]]]);
  });

  it("a failed save confirms nothing; the next save confirms its seqs", async () => {
    save.mockRejectedValueOnce(new Error("disk full"));
    markSeqApplied(6);
    await flush();
    expect(confirm).not.toHaveBeenCalled();
    await flush();
    expect(confirm.mock.calls).toEqual([[[6]]]);
  });

  it("a failed confirm keeps the save and its seqs", async () => {
    confirm.mockRejectedValueOnce(new Error("registry gone"));
    markSeqApplied(3);
    await expect(flush()).resolves.toBeUndefined();
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("registry gone"));
    expect(takeAppliedSeqs()).toEqual([3]);
  });
});

describe("returned items reach main through its load and its applied report", () => {
  const confirm = vi.mocked(windowConfirmMainFlush);
  const save = vi.mocked(saveAppState);
  const flush = () => useViewerStore.getState().flushPersist();
  const DOCS = "acme:docs";
  const GENERAL = "zeta:general";
  const A_DOC = "/zeta/teams/general/a.md";
  const B_DOC = "/acme/teams/docs/b.md";
  const A = itemKeyForTab(GENERAL, { path: A_DOC });
  const B = itemKeyForTab(DOCS, { path: B_DOC });
  const team = (name: string) => ({ name, source_repos: [] });
  const org = (slug: string, teams: string[]) => ({
    slug,
    display_name: slug,
    created_at: new Date(0).toISOString(),
    remote_url: null,
    config_flags: {},
    people: [],
    teams: teams.map(team),
    org_root: `/${slug}`,
  });
  const ZETA = org("zeta", ["general"]);
  const ORGS = [org("acme", ["general", "docs"]), ZETA];
  const tabs = (teamKey: string) =>
    (useViewerStore.getState().openTabs[teamKey] ?? []).map((t) => t.path);
  /** `app-state.json` with `paths` open in the docs team. */
  const saved = (paths: string[]) =>
    JSON.stringify({
      viewer: {
        schemaVersion: 9,
        openTabs: { [DOCS]: paths.map((path) => ({ path, name: path.split("/").pop() })) },
      },
    });
  /** The registry's answer to the applied report: first `main` hears the journal's entries
   *  still returning, as `window:items-returned {reason: boot}`. */
  const journal = (entries: Array<[ItemKey, number]>) =>
    applied.mockImplementation(async () => {
      if (entries.length > 0) {
        applyReturnedItems({
          items: entries.map(([key]) => key),
          reason: "boot",
          seqs: entries.map(([, seq]) => seq),
        });
      }
      return { notices: [] };
    });
  /** A reload: `main`'s window state starts over, and its load reads `state`. */
  const reload = (state: string) => {
    resetBootReturnForTests();
    resetWaitingItemsForTests();
    applied.mockClear();
    useViewerStore.setState({ openTabs: {}, activeTab: {}, stateLoaded: false });
    vi.mocked(loadAppState).mockResolvedValueOnce(state);
    return boot();
  };

  beforeEach(async () => {
    resetWaitingItemsForTests();
    useOrgStore.setState({
      orgs: ORGS,
      discoveryComplete: true,
      // No active org: the load has no workspace repos to wait for.
      activeOrgSlug: null,
      activeTeamName: null,
    });
    await boot();
    await flush();
    confirm.mockReset().mockResolvedValue(undefined);
    save.mockReset().mockResolvedValue(undefined);
  });

  it("a mixed event confirms only the item with a seq, and only once it has opened", async () => {
    // A has no journal entry and its org is listed; B's org is still loading, so its open
    // waits.
    useOrgStore.setState({ orgs: [ZETA], discoveryComplete: false });
    applyReturnedItems({ items: [A, B], reason: "boot", seqs: [null, 9] });
    expect(tabs(GENERAL)).toEqual([A_DOC]);
    expect(tabs(DOCS)).toEqual([]);
    await flush();
    expect(confirm).not.toHaveBeenCalled();
    useOrgStore.setState({ orgs: ORGS, discoveryComplete: true });
    expect(tabs(GENERAL)).toEqual([A_DOC]);
    expect(tabs(DOCS)).toEqual([B_DOC]);
    await flush();
    expect(confirm.mock.calls).toEqual([[[9]]]);
  });

  it("boot_item_in_both_stores_opens_once", async () => {
    journal([[B, 12]]);
    await reload(saved([B_DOC]));
    expect(applied).toHaveBeenCalledTimes(1);
    expect(tabs(DOCS)).toEqual([B_DOC]);
    await flush();
    expect(confirm.mock.calls).toEqual([[[12]]]);
  });

  it("an item in both a restored satellite and main's saved state opens only in the satellite", async () => {
    // A crash mid-move left B in main's app-state.json and in a satellite's entry; the boot
    // restored the satellite with B, so main's hydrate pull reads B as satellite-owned.
    vi.mocked(windowGetSlice).mockResolvedValueOnce({
      label: "main",
      kind: "main",
      number: 1,
      version: 2,
      layoutRef: null,
      items: [],
      pending: false,
      owners: { [canonicalItemKey(B)]: "pane-0b8e4e2a-5b2a-4c1e-9f3a-7d6c5b4a3f21" },
    });
    journal([]);
    try {
      await reload(saved([B_DOC]));
      expect(tabs(DOCS)).toEqual([]);
    } finally {
      resetOwnerMapForTests();
    }
  });

  it("reload_with_outstanding_entry_opens_once", async () => {
    journal([[B, 13]]);
    await reload(saved([]));
    expect(tabs(DOCS)).toEqual([B_DOC]);
    // Saved, but the confirm never landed: the entry is outstanding when main reloads.
    confirm.mockRejectedValueOnce(new Error("registry gone"));
    await flush();
    await reload(saved([B_DOC]));
    expect(tabs(DOCS)).toEqual([B_DOC]);
    await flush();
    expect(confirm.mock.calls.slice(1)).toEqual([[[13]]]);
  });

  it("profile_switch_load_opens_new_profile_items_once", async () => {
    const C_DOC = "/acme/teams/docs/c.md";
    journal([[B, 14]]);
    await reload(saved([]));
    await flush();
    expect(confirm.mock.calls).toEqual([[[14]]]);
    // The switch: main's state is saved under the old profile, then the new one's loads, and
    // the registry sends the new profile's outstanding entry.
    await flushViewerForProfileSwitch();
    journal([[itemKeyForTab(DOCS, { path: C_DOC }), 15]]);
    useViewerStore.setState({ stateLoaded: false });
    vi.mocked(loadAppState).mockResolvedValueOnce(saved([]));
    await boot();
    expect(tabs(DOCS)).toEqual([C_DOC]);
    await flush();
    expect(confirm.mock.calls).toEqual([[[14]], [[15]]]);
  });

  it("switch_returned_items_reloaded_before_the_confirm_open_once", async () => {
    journal([]);
    await reload(saved([]));
    // The switch returned B into main, which saved it and reloaded before confirming it: the
    // reloaded state holds B, and the registry re-sends B's outstanding entry.
    applyReturnedItems({ items: [B], reason: "profile_switch", seqs: [16] });
    expect(tabs(DOCS)).toEqual([B_DOC]);
    journal([[B, 16]]);
    await reload(saved([B_DOC]));
    expect(tabs(DOCS)).toEqual([B_DOC]);
    await flush();
    expect(confirm.mock.calls).toEqual([[[16]]]);
  });

  describe("an event's seqs are claims the journal checks", () => {
    const returning = vi.mocked(windowReturning);
    beforeEach(() => {
      returning.mockReset().mockResolvedValue([]);
      useViewerStore.setState({ openTabs: {}, activeTab: {} });
    });

    it("a journal seq named for another item is not confirmed, and the real entry still reopens", async () => {
      returning.mockResolvedValue([{ seq: 9, key: B }]);
      // Any window can send this: seq 9 is B's, the event names A.
      await receiveItemsReturned({ items: [A], reason: "close", seqs: [9] });
      expect(tabs(GENERAL)).toEqual([A_DOC]);
      await flush();
      expect(confirm).not.toHaveBeenCalled();
      await receiveItemsReturned({ items: [B], reason: "boot", seqs: [9] });
      expect(tabs(DOCS)).toEqual([B_DOC]);
      await flush();
      expect(confirm.mock.calls).toEqual([[[9]]]);
    });

    it("a removed_team naming a real entry whose team main still lists is not confirmed", async () => {
      returning.mockResolvedValue([{ seq: 9, key: B }]);
      await receiveItemsReturned({ items: [B], reason: "removed_team", seqs: [9] });
      expect(tabs(DOCS)).toEqual([]);
      await flush();
      expect(confirm).not.toHaveBeenCalled();
    });

    it("a seq the journal does not hold is not confirmed, and the item still opens", async () => {
      await receiveItemsReturned({ items: [B], reason: "move", seqs: [12] });
      expect(tabs(DOCS)).toEqual([B_DOC]);
      await flush();
      expect(confirm).not.toHaveBeenCalled();
    });

    it("a failed journal read keeps no seq", async () => {
      returning.mockRejectedValue(new Error("registry gone"));
      await receiveItemsReturned({ items: [B], reason: "move", seqs: [12] });
      expect(tabs(DOCS)).toEqual([B_DOC]);
      await flush();
      expect(confirm).not.toHaveBeenCalled();
    });

    it("an event with no seqs reads nothing", async () => {
      await receiveItemsReturned({ items: [B], reason: "move", seqs: [null] });
      expect(returning).not.toHaveBeenCalled();
      expect(tabs(DOCS)).toEqual([B_DOC]);
    });
  });
});
