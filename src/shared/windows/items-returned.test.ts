// SPDX-License-Identifier: MIT
/** `main` opens a returned item in its origin team, without changing the active team. */
import "@/test/prefs-state-fixture";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowGetSlice: vi.fn().mockRejectedValue(new Error("no registry")),
  windowFocusOwner: vi.fn().mockResolvedValue("sat-1"),
}));

const closed = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock(
  "@/features/viewer/lib/cli-workspace/transport/terminal-layout-source",
  async (original) => ({
    ...(await original<object>()),
    terminalCloseTab: closed,
  }),
);

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { logger } from "@/shared/lib/logger";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import * as orgStore from "@/shared/stores/org-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { canonicalItemKey, itemKeyForTab } from "./item-key";
import { resetBootReturnForTests, takeAppliedSeqs } from "./boot-return";
import { applyReturnedItems, repoPathForItem, resetWaitingItemsForTests } from "./items-returned";
import { applyOwnerMap, resetOwnerMapForTests } from "./owner-map";
import type { Org } from "@/shared/types/domain";
import type { ItemsReturned } from "./window-slice";

const ACTIVE = "acme:general";
const ORIGIN = "acme:docs";
const DOC = "/acme/teams/docs/guide.md";
const KEY = itemKeyForTab(ORIGIN, { path: DOC });

const team = (name: string) => ({ name, source_repos: [] });
const tabs = (teamKey: string) =>
  (useViewerStore.getState().openTabs[teamKey] ?? []).map((t) => t.path);

/** A return whose items have no journal entry. */
const apply = ({ items, reason }: Omit<ItemsReturned, "seqs">) =>
  applyReturnedItems({ items, reason, seqs: items.map(() => null) });

/** The docs team as main sees it once it was removed: gone from its org. */
const removeDocs = () =>
  useOrgStore.setState({
    orgs: useOrgStore.getState().orgs.map((org) => ({ ...org, teams: [team("general")] })),
  });

const notices = vi.spyOn(toast, "info").mockImplementation(() => "");
const warns = vi.spyOn(logger, "warn").mockImplementation(() => {});

beforeEach(() => {
  notices.mockClear();
  warns.mockClear();
  resetOwnerMapForTests();
  resetWaitingItemsForTests();
  resetBootReturnForTests();
  useOrgStore.setState({
    orgs: [
      {
        slug: "acme",
        display_name: "Acme",
        created_at: new Date(0).toISOString(),
        remote_url: null,
        config_flags: {},
        people: [],
        teams: [team("general"), team("docs")],
        org_root: "/acme",
      },
    ],
    discoveryComplete: true,
    activeOrgSlug: "acme",
    activeTeamName: "general",
  });
  useViewerStore.setState({
    openTabs: { [ACTIVE]: [{ path: "/acme/a.md", name: "a.md" }] },
    activeTab: { [ACTIVE]: "/acme/a.md" },
    editingDirtyPaths: {},
    stateLoaded: true,
  });
});

describe("items returned to main", () => {
  it("opens the item in its origin team without changing the active team", () => {
    apply({ items: [KEY], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(useViewerStore.getState().activeTab[ORIGIN]).toBe(DOC);
    expect(getActiveTeamKey()).toBe(ACTIVE);
    expect(tabs(ACTIVE)).toEqual(["/acme/a.md"]);
    expect(useViewerStore.getState().activeTab[ACTIVE]).toBe("/acme/a.md");
  });

  it("opens it once when the tab is already open", () => {
    apply({ items: [KEY], reason: "move" });
    apply({ items: [KEY], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([DOC]);
  });

  it("opens it once the owner map that reached main first no longer names a satellite", () => {
    applyOwnerMap({ [canonicalItemKey(KEY)]: "sat-1" });
    applyOwnerMap({});
    apply({ items: [KEY], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([DOC]);
  });

  it("skips a known item kind that is not a tab, with no notice", () => {
    apply({ items: [{ kind: "tile", team: ORIGIN, id: "t-1" }], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([]);
  });

  it("resolves the repo through the team's content context, null while it is not ready", () => {
    expect(repoPathForItem(KEY)).toBe("team:acme:docs");
    useOrgStore.setState({ orgs: [], discoveryComplete: false });
    expect(repoPathForItem(KEY)).toBeNull();
    apply({ items: [KEY], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([]);
  });

  it("queues an item whose team is not ready and opens it once the team is", () => {
    const ready = useOrgStore.getState().orgs;
    useOrgStore.setState({ orgs: [], discoveryComplete: false });
    apply({ items: [KEY, KEY], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([]);
    useOrgStore.setState({ orgs: ready, discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(getActiveTeamKey()).toBe(ACTIVE);
  });

  it("drops a queued item whose team is unavailable, and ends the org-store subscription", () => {
    const ready = useOrgStore.getState().orgs;
    useOrgStore.setState({ orgs: [], discoveryComplete: false });
    apply({ items: [KEY], reason: "move" });
    useOrgStore.setState({ orgs: [], discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices.mock.calls).toEqual([
      ["Couldn't reopen 1 item of docs: the team isn't available"],
    ]);
    useOrgStore.setState({ orgs: ready, discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([]);
  });

  it("drops a queued item whose org has no teams, and ends the org-store subscription", () => {
    const ready = useOrgStore.getState().orgs;
    useOrgStore.setState({ orgs: [], discoveryComplete: false });
    apply({ items: [KEY], reason: "move" });
    useOrgStore.setState({ orgs: [{ ...ready[0]!, teams: [] }], discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices.mock.calls).toEqual([
      ["Couldn't reopen 1 item of docs: the team isn't available"],
    ]);
    useOrgStore.setState({ orgs: ready, discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([]);
  });
});

const DOCS_B = itemKeyForTab(ORIGIN, { path: "/acme/teams/docs/b.md" });
const GENERAL = itemKeyForTab(ACTIVE, { path: "/acme/teams/general/c.md" });
const NEWER = { kind: "hologram", team: ORIGIN, id: "h-1" };

describe("items returned by kind", () => {
  it("opens no item of an unknown kind and posts one notice for all of them", () => {
    apply({
      items: [NEWER, { ...NEWER, id: "h-2" }, KEY],
      reason: "close",
    });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(notices.mock.calls).toEqual([["Couldn't reopen 2 items from a newer version"]]);
  });

  it("posts no notice for an unknown kind a move brings back, and opens nothing", () => {
    apply({ items: [NEWER], reason: "move" });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices).not.toHaveBeenCalled();
  });

  it("leaves an unknown kind's notice, unshown on its move, for the item sent again at boot", () => {
    applyReturnedItems({ items: [NEWER], reason: "move", seqs: [15] });
    expect(notices).not.toHaveBeenCalled();
    applyReturnedItems({ items: [NEWER], reason: "boot", seqs: [15] });
    applyReturnedItems({ items: [NEWER], reason: "boot", seqs: [15] });
    expect(notices.mock.calls).toEqual([["Couldn't reopen 1 item from a newer version"]]);
  });

  it("opens a tab for every reason a window goes away", () => {
    for (const reason of ["close", "crash", "boot", "failed_restore", "profile_switch"] as const) {
      useViewerStore.setState({ openTabs: {}, activeTab: {} });
      apply({ items: [KEY], reason });
      expect(tabs(ORIGIN), reason).toEqual([DOC]);
    }
    expect(notices).not.toHaveBeenCalled();
  });
});

describe("tile items", () => {
  const SHELL = { kind: "tile", team: ORIGIN, id: "tab-7" };
  const AGENT = { kind: "tile", team: ORIGIN, id: "agent:acme:docs/ada" };
  const BOARD = { kind: "tile", team: ORIGIN, id: "dashboard:team:acme:docs/board" };
  const opened = () => vi.spyOn(useViewerStore.getState(), "openFile").mockClear();

  beforeEach(() => {
    closed.mockClear();
    useInboxSessionsStore.setState({
      sessions: [{ handle: "_worker/acme/docs/ada", state: "running", sessionId: "s-ada" }],
    } as never);
  });

  it.each(["close", "crash", "move"] as const)(
    "opens nothing for a tile on %s, applies its seq at once and ends no session",
    (reason) => {
      const open = opened();
      applyReturnedItems({ items: [SHELL, AGENT, BOARD], reason, seqs: [4, 5, 6] });
      expect(open).not.toHaveBeenCalled();
      expect(tabs(ORIGIN)).toEqual([]);
      expect(takeAppliedSeqs()).toEqual([4, 5, 6]);
      expect(closed).not.toHaveBeenCalled();
      expect(notices).not.toHaveBeenCalled();
    },
  );

  it("opens no file tab for a tab a Bring here moved for a tile, and applies its seq", () => {
    const open = opened();
    applyReturnedItems({ items: [KEY], reason: "move", seqs: [8], viaTile: BOARD.id });
    expect(open).not.toHaveBeenCalled();
    expect(tabs(ORIGIN)).toEqual([]);
    expect(takeAppliedSeqs()).toEqual([8]);
  });

  it("opens a moved tab with no viaTile as a file tab", () => {
    applyReturnedItems({ items: [KEY], reason: "move", seqs: [8] });
    expect(tabs(ORIGIN)).toEqual([DOC]);
  });

  it("a context detach returns removed_team and ends no session", () => {
    apply({ items: [SHELL, AGENT, BOARD], reason: "removed_team" });
    expect(closed).not.toHaveBeenCalled();
    expect(notices.mock.calls).toEqual([["Closed 3 items of docs: the team was removed"]]);
  });

  it("ends the sessions of a removed team's terminal tiles, and opens nothing", () => {
    const open = opened();
    const deleting = vi.spyOn(orgStore, "teamDeletionInFlight").mockReturnValue(true);
    apply({ items: [SHELL, AGENT, BOARD], reason: "removed_team" });
    expect(open).not.toHaveBeenCalled();
    expect(closed.mock.calls).toEqual([
      ["tab-7", "kill"],
      ["s-ada", "kill"],
    ]);
    expect(notices.mock.calls).toEqual([["Closed 3 items of docs: the team was removed"]]);
    deleting.mockRestore();
  });
});

describe("items of a removed team", () => {
  it("opens nothing and posts one notice for the team", () => {
    apply({
      items: [KEY, DOCS_B, { kind: "workspace", team: ORIGIN, id: "ws-1" }],
      reason: "removed_team",
    });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices.mock.calls).toEqual([["Closed 3 items of docs: the team was removed"]]);
  });

  it("posts one notice per team, each with its own count", () => {
    apply({ items: [KEY, GENERAL, DOCS_B], reason: "removed_team" });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(tabs(ACTIVE)).toEqual(["/acme/a.md"]);
    expect(notices.mock.calls).toEqual([
      ["Closed 2 items of docs: the team was removed"],
      ["Closed 1 item of general: the team was removed"],
    ]);
  });
});

describe("items of an unavailable team", () => {
  it.each(["boot", "failed_restore"] as const)(
    "a %s return of a team that is not listed opens nothing and posts one notice, with no warn-only drop",
    (reason) => {
      const [org] = useOrgStore.getState().orgs;
      useOrgStore.setState({ orgs: [{ ...org!, teams: [team("general")] }] });
      apply({ items: [KEY, DOCS_B], reason });
      expect(tabs(ORIGIN)).toEqual([]);
      expect(notices.mock.calls).toEqual([
        ["Couldn't reopen 2 items of docs: the team isn't available"],
      ]);
      expect(warns).not.toHaveBeenCalled();
    },
  );

  it("an archived team's items are not reopened, and not called removed", () => {
    const [org] = useOrgStore.getState().orgs;
    useOrgStore.setState({
      orgs: [{ ...org!, teams: [{ ...team("docs"), archived: true }, team("general")] }],
    });
    apply({ items: [KEY], reason: "close" });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices.mock.calls).toEqual([
      ["Couldn't reopen 1 item of docs: the team isn't available"],
    ]);
  });

  it("a boot return to an org with no teams opens nothing and posts one notice", () => {
    const [org] = useOrgStore.getState().orgs;
    useOrgStore.setState({ orgs: [{ ...org!, teams: [] }] });
    apply({ items: [KEY], reason: "boot" });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices.mock.calls).toEqual([
      ["Couldn't reopen 1 item of docs: the team isn't available"],
    ]);
  });
});

describe("outcomes: what an item's seq does", () => {
  const notReady = () => useOrgStore.setState({ orgs: [], discoveryComplete: false });

  it("outcome_removed_team_confirms", () => {
    removeDocs();
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [3] });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices.mock.calls).toEqual([["Closed 1 item of docs: the team was removed"]]);
    expect(takeAppliedSeqs()).toEqual([3]);
  });

  it("a removed_team for a team main still lists leaves its seq outstanding", () => {
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [3] });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it("a removed_team arriving before main's org refresh confirms once the refresh drops the team", () => {
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [3] });
    expect(takeAppliedSeqs()).toEqual([]);
    removeDocs();
    expect(takeAppliedSeqs()).toEqual([3]);
    removeDocs();
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it("a removed_team arriving before main's org list confirms once the org is listed without the team", () => {
    const [org] = useOrgStore.getState().orgs;
    notReady();
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [3] });
    expect(takeAppliedSeqs()).toEqual([]);
    useOrgStore.setState({
      orgs: [{ ...org!, teams: [team("general")] }],
      discoveryComplete: true,
    });
    expect(takeAppliedSeqs()).toEqual([3]);
  });

  it("a detached org (no longer listed) confirms a removed_team", () => {
    useOrgStore.setState({ orgs: [] });
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [3] });
    expect(takeAppliedSeqs()).toEqual([3]);
  });

  it.each([
    [
      "the team is archived",
      (org: Org) => ({ ...org, teams: [{ ...team("docs"), archived: true }, team("general")] }),
    ],
    ["the org has no root", (org: Org) => ({ ...org, org_root: "" })],
    ["the org lists no teams", (org: Org) => ({ ...org, teams: [] })],
    [
      "every team of the org is archived",
      (org: Org) => ({
        ...org,
        teams: [
          { ...team("docs"), archived: true },
          { ...team("general"), archived: true },
        ],
      }),
    ],
  ])("a removed_team is not confirmed while %s", (_, change) => {
    const [org] = useOrgStore.getState().orgs;
    useOrgStore.setState({ orgs: [change(org!)] });
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [3] });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it.todo("outcome_removed_workspace_confirms: once main hears a workspace was removed");

  it("outcome_unknown_kind_outstanding", () => {
    for (let i = 0; i < 2; i++) applyReturnedItems({ items: [NEWER], reason: "boot", seqs: [4] });
    expect(notices.mock.calls).toEqual([["Couldn't reopen 1 item from a newer version"]]);
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it("outcome_team_gone_on_arrival_outstanding", () => {
    const [org] = useOrgStore.getState().orgs;
    useOrgStore.setState({ orgs: [{ ...org!, teams: [team("general")] }] });
    for (let i = 0; i < 2; i++) applyReturnedItems({ items: [KEY], reason: "boot", seqs: [5] });
    expect(notices.mock.calls).toEqual([
      ["Couldn't reopen 1 item of docs: the team isn't available"],
    ]);
    // Not queued: the team coming back opens nothing until the item is sent again.
    useOrgStore.setState({ orgs: [org!] });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it("outcome_opened_confirms", () => {
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [6] });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(takeAppliedSeqs()).toEqual([6]);
  });

  it("outcome_deduped_confirms", () => {
    apply({ items: [KEY], reason: "move" });
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [7] });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(takeAppliedSeqs()).toEqual([7]);
  });

  it("outcome_queued_then_opened_confirms", () => {
    const ready = useOrgStore.getState().orgs;
    notReady();
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [8] });
    expect(takeAppliedSeqs()).toEqual([]);
    useOrgStore.setState({ orgs: ready, discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(takeAppliedSeqs()).toEqual([8]);
  });

  it("outcome_queued_then_unavailable_outstanding", () => {
    notReady();
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [9] });
    useOrgStore.setState({ orgs: [], discoveryComplete: true });
    // Sent again by the next applied report: the notice has shown this launch.
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [9] });
    expect(notices.mock.calls).toEqual([
      ["Couldn't reopen 1 item of docs: the team isn't available"],
    ]);
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it("outcome_kind_without_opener_outstanding", () => {
    const notes = { kind: "notes", team: ORIGIN, id: "n-1" };
    for (let i = 0; i < 2; i++) applyReturnedItems({ items: [notes], reason: "boot", seqs: [10] });
    expect(tabs(ORIGIN)).toEqual([]);
    expect(notices).not.toHaveBeenCalled();
    expect(takeAppliedSeqs()).toEqual([]);
  });

  it("outcome_open_throws_outstanding", () => {
    const { openFile } = useViewerStore.getState();
    useViewerStore.setState({
      openFile: () => {
        throw new Error("no such tab");
      },
    });
    try {
      applyReturnedItems({ items: [KEY], reason: "boot", seqs: [11] });
    } finally {
      useViewerStore.setState({ openFile });
    }
    expect(takeAppliedSeqs()).toEqual([]);
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("did not open"));
    // Sent again, it opens and confirms.
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [11] });
    expect(takeAppliedSeqs()).toEqual([11]);
  });

  it("outcome_queued_seq_replaced_by_newest", () => {
    const ready = useOrgStore.getState().orgs;
    notReady();
    applyReturnedItems({ items: [KEY], reason: "boot", seqs: [7] });
    applyReturnedItems({ items: [KEY], reason: "move", seqs: [8] });
    useOrgStore.setState({ orgs: ready, discoveryComplete: true });
    expect(tabs(ORIGIN)).toEqual([DOC]);
    expect(takeAppliedSeqs()).toEqual([8]);
  });
});

describe("a confirming outcome schedules the save that confirms it", () => {
  const persistState = vi.fn();
  const live = useViewerStore.getState().persistState;
  beforeEach(() => {
    persistState.mockClear();
    useViewerStore.setState({ persistState });
    return () => useViewerStore.setState({ persistState: live });
  });

  it("an item closed with its removed team, which changes no state, schedules a save", () => {
    removeDocs();
    applyReturnedItems({ items: [KEY], reason: "removed_team", seqs: [13] });
    expect(takeAppliedSeqs()).toEqual([13]);
    expect(persistState).toHaveBeenCalledTimes(1);
  });

  it("an outstanding item schedules none", () => {
    applyReturnedItems({ items: [NEWER], reason: "boot", seqs: [14] });
    expect(persistState).not.toHaveBeenCalled();
  });
});
