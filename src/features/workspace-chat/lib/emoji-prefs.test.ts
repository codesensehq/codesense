// SPDX-License-Identifier: MIT
/**
 * The React composers' Recent and tone live in the Inbox pane's prefs entry, so they survive a
 * reload and the pane and the composers share one list.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { store } = vi.hoisted(() => ({ store: { raw: "{}", failLoad: false } }));

vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  loadAppState: vi.fn(async () => {
    if (store.failLoad) throw new Error("unreadable");
    return store.raw;
  }),
  saveAppState: vi.fn(async (s: string, patch?: boolean) => {
    const { applyFieldPatch } = await import("@/shared/lib/field-patch");
    store.raw = patch ? JSON.stringify(applyFieldPatch(JSON.parse(store.raw), JSON.parse(s))) : s;
  }),
}));
vi.mock("@/shared/lib/local-profile-session", () => ({
  rendererPrincipal: vi.fn(async () => "p1"),
}));

import { saveAppState, type PaneEntry, type PaneListing } from "@/tauri/commands";
import { DASHBOARD_PREFS_MAX_BYTES } from "@/features/dashboard/lib/dashboard-prefs";
import { useDashboardProfileStore } from "@/features/dashboard/lib/dashboard-profile";
import { usePrefsStore } from "@/features/dashboard/lib/prefs-store";
import { paneListingCache, usePaneStore } from "@/features/shell/right-pane/panes/pane-store";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  emojiPrefsTarget,
  fromTuples,
  resetEmojiPrefs,
  toTuples,
  useEmojiPrefs,
  validTone,
} from "./emoji-prefs";

const ORG = "acme";
const BUILTIN = `dashboard:built-in:${ORG}/inbox`;
const FORK = `dashboard:team:${ORG}:web/inbox`;
const smile = { e: "😀", name: "grinning face", toneable: 0 as const };
const wave = { e: "👋", name: "waving hand", toneable: 1 as const };

const entries = () => JSON.parse(store.raw).dashboardPrefs ?? {};
const seed = (key: string, data: Record<string, unknown>) => {
  store.raw = JSON.stringify({ dashboardPrefs: { [key]: { data, at: Date.now() } } });
};
const pane = (scope: "team" | "built-in"): PaneEntry => ({
  id: "inbox",
  scope: "team",
  title: "Inbox",
  surface: "inbox",
  dashboardRef:
    scope === "team"
      ? { scope, org: ORG, team: "web", id: "inbox" }
      : { scope, org: ORG, id: "inbox" },
  path: `/ctx/${scope}/panes/inbox.html`,
  panesDir: `/ctx/${scope}/panes`,
  panelId: `pane:${scope}:inbox`,
});
const listing = (...panes: PaneEntry[]): PaneListing => ({ contentRoot: "/ctx", chain: [], panes });

beforeEach(() => {
  resetEmojiPrefs();
  store.raw = "{}";
  store.failLoad = false;
  vi.mocked(saveAppState).mockClear();
  usePrefsStore.setState({ principal: null, owned: {}, ownedReady: false, parked: false });
  useOrgStore.setState({ activeOrgSlug: ORG, activeTeamName: "web" });
  usePaneStore.setState({ teamKey: null, listing: null });
  paneListingCache.delete(`${ORG}:web`);
  useDashboardProfileStore.setState({ org: null, profile: null, warm: {} });
});

describe("stored values", () => {
  it("round-trips Recent through the pane's tuples", () => {
    expect(toTuples([smile, wave, { e: "x", name: "x" }])).toEqual([
      ["😀", "grinning face", 0],
      ["👋", "waving hand", 1],
      ["x", "x", 0],
    ]);
    expect(fromTuples(toTuples([smile, wave]))).toEqual([smile, wave]);
  });

  it("loads bad data as [] or 0 without throwing, and caps count and lengths", () => {
    for (const bad of [null, "x", 3, {}, [null], [[1, "a"]], [["a", 2]], [[""]]])
      expect(fromTuples(bad)).toEqual([]);
    expect(fromTuples([["😀", "a", 7]])).toEqual([{ e: "😀", name: "a", toneable: 0 }]);
    expect(fromTuples([["😀", "a", ["1", "2"]]])[0].toneable).toBe(0);
    const five = ["a", "b", "c", "d", "e"];
    expect(fromTuples([["😀", "a", five]])[0].toneable).toEqual(five);
    expect(fromTuples([["x".repeat(17), "a", 0]])).toEqual([]);
    expect(fromTuples([["😀", "n".repeat(65), 0]])).toEqual([]);
    const many = Array.from({ length: 30 }, (_, i) => [`e${i}`, `n${i}`, 0]);
    expect(fromTuples([...many, ...many])).toHaveLength(16);
    expect(
      fromTuples([
        ["a", "1", 0],
        ["a", "2", 0],
      ]),
    ).toEqual([{ e: "a", name: "1", toneable: 0 }]);
    for (const bad of [-1, 6, 2.5, "3", null, undefined]) expect(validTone(bad)).toBe(0);
    expect(validTone(5)).toBe(5);
  });
});

describe("the entry's key", () => {
  it("is the built-in Inbox's with no listing, the visible fork's with one, none with no team", () => {
    expect(emojiPrefsTarget(`${ORG}:web`, undefined)).toEqual({ key: BUILTIN });
    expect(emojiPrefsTarget(`${ORG}:web`, [pane("built-in"), pane("team")])).toEqual({
      key: FORK,
    });
    expect(emojiPrefsTarget(null, undefined)).toBeNull();
    expect(emojiPrefsTarget("_no_team:_none", undefined)).toBeNull();
  });

  it("follows a private install's source until it writes", () => {
    const source = { scope: "built-in" as const, org: ORG, id: "inbox" };
    const installed: PaneEntry = {
      ...pane("built-in"),
      id: "installed-1",
      scope: "private",
      dashboardRef: { scope: "private", org: ORG, id: "installed-1", installedFrom: source },
    };
    expect(emojiPrefsTarget(`${ORG}:web`, [installed])).toEqual({
      key: `dashboard:private:${ORG}/installed-1`,
      installedFrom: source,
    });
  });
});

describe("useEmojiPrefs", () => {
  it("reads the pane's Recent and tone from its entry", async () => {
    seed(BUILTIN, { reactionRecents: [["👋", "waving hand", 1]], skinTone: 3 });
    const { result } = renderHook(() => useEmojiPrefs());
    await waitFor(() => expect(result.current.recents()).toEqual([wave]));
    expect(result.current.tone()).toBe(3);
  });

  it("a pick lands in the entry as a tuple and no other key changes", async () => {
    seed(BUILTIN, { drafts: { t: "hi" }, reactionRecents: [["👋", "waving hand", 1]] });
    const { result } = renderHook(() => useEmojiPrefs());
    await waitFor(() => expect(result.current.recents()).toEqual([wave]));
    act(() => result.current.remember(smile));
    expect(result.current.recents()).toEqual([smile, wave]);
    await waitFor(() =>
      expect(entries()[BUILTIN].data).toEqual({
        drafts: { t: "hi" },
        reactionRecents: [
          ["😀", "grinning face", 0],
          ["👋", "waving hand", 1],
        ],
      }),
    );
    act(() => result.current.setTone(2));
    await waitFor(() => expect(entries()[BUILTIN].data.skinTone).toBe(2));
    expect(entries()[BUILTIN].data.drafts).toEqual({ t: "hi" });
  });

  it("follows the key when the listing or the profile's choice arrives after mount", async () => {
    seed(FORK, { reactionRecents: [["👋", "waving hand", 1]] });
    const { result } = renderHook(() => useEmojiPrefs());
    act(() => result.current.remember(smile));
    await waitFor(() => expect(entries()[BUILTIN]).toBeTruthy());
    // Another team's listing doesn't count.
    act(() => usePaneStore.setState({ teamKey: `${ORG}:other`, listing: listing(pane("team")) }));
    expect(result.current.recents()).toEqual([smile]);
    // The team's listing arrives with a fork.
    act(() =>
      usePaneStore.getState().setListing(`${ORG}:web`, listing(pane("built-in"), pane("team"))),
    );
    await waitFor(() => expect(result.current.recents()).toEqual([wave]));
    // The profile chooses the built-in.
    act(() =>
      useDashboardProfileStore.setState({
        org: ORG,
        profile: {
          slots: {},
          rightPaneSurfaces: { inbox: { scope: "built-in", org: ORG, id: "inbox" } },
        } as never,
      }),
    );
    await waitFor(() => expect(result.current.recents()).toEqual([smile]));
  });

  it("a pane write shows in an open composer without a remount", async () => {
    usePrefsStore.setState({ principal: "p1", owned: { dashboardPrefs: {} }, ownedReady: true });
    const { result } = renderHook(() => useEmojiPrefs());
    act(() =>
      usePrefsStore.setState({
        owned: {
          dashboardPrefs: {
            [BUILTIN]: {
              data: { reactionRecents: [["👋", "waving hand", 1]], skinTone: 4 },
              at: 1,
            },
          },
        },
      }),
    );
    expect(result.current.recents()).toEqual([wave]);
    expect(result.current.tone()).toBe(4);
  });

  it("with no team, nothing is written and Recent lasts the session (guard)", async () => {
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    const first = renderHook(() => useEmojiPrefs());
    act(() => first.result.current.remember(smile));
    act(() => first.result.current.setTone(3));
    first.unmount();
    const again = renderHook(() => useEmojiPrefs());
    expect(again.result.current.recents()).toEqual([smile]);
    expect(again.result.current.tone()).toBe(3);
    await new Promise((r) => setTimeout(r, 0));
    expect(saveAppState).not.toHaveBeenCalled();
  });

  it("a failed read keeps session memory and throws nothing", async () => {
    store.failLoad = true;
    const { result } = renderHook(() => useEmojiPrefs());
    act(() => result.current.remember(smile));
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.recents()).toEqual([smile]);
  });

  it("a write refused as too-large keeps the pick in memory", async () => {
    seed(BUILTIN, { drafts: { t: "x".repeat(DASHBOARD_PREFS_MAX_BYTES) } });
    const { result } = renderHook(() => useEmojiPrefs());
    await new Promise((r) => setTimeout(r, 0));
    act(() => result.current.remember(smile));
    await new Promise((r) => setTimeout(r, 10));
    expect(entries()[BUILTIN].data.reactionRecents).toBeUndefined();
    expect(result.current.recents()).toEqual([smile]);
  });
});
