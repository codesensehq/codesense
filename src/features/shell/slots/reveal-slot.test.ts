// SPDX-License-Identifier: MIT
import type { DashboardRef } from "@/tauri/commands";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dashboardSelected, declaresSlot, revealSlot, resolveSlot } from "./reveal-slot";
import { paneDefinitions } from "../right-pane/panes/use-register-pane-panels";
import { useOrgStore } from "@/shared/stores/org-store";
import { usePaneStore } from "../right-pane/panes/pane-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  setSurfaceDashboard,
  useDashboardProfileStore,
} from "@/features/dashboard/lib/dashboard-profile";
import {
  defaultRightPaneLayout,
  INBOX_PANEL_ID,
  SCRATCH_PANEL_ID,
} from "../right-pane/right-pane-layout";
import { asAgent } from "@/shared/lib/unasked-focus";
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  readDashboardProfile: vi.fn(async () => null),
  writeDashboardProfile: vi.fn(async (_org, profile) => profile),
}));
const tiles = vi.hoisted(() => ({ open: vi.fn((_scope: string, _key: string) => true) }));
const { openNoteTile } = vi.hoisted(() => ({ openNoteTile: vi.fn(async () => null) }));
vi.mock("@/features/notes/lib/open-note", () => ({ openNoteTile }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles: tiles.open,
}));
const ref = { scope: "team" as const, org: "acme", team: "dev", id: "inbox" };
beforeEach(() => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "dev" });
  usePaneStore.setState({
    teamKey: "acme:dev",
    listing: {
      contentRoot: "/ctx",
      chain: ["dev"],
      panes: [
        {
          id: "inbox",
          title: "Triage",
          scope: "team",
          team: "dev",
          surface: "human-inbox",
          path: "/ctx/panes/inbox.html",
          panesDir: "/ctx/panes",
          panelId: "pane:acme:dev/inbox",
          dashboardRef: ref,
          status: "rejected",
          rejectedReason: "unknown capability",
        },
      ],
    },
    pendingIntents: {},
    knownEntries: {},
  });
  useDashboardProfileStore.setState({
    org: "acme",
    profile: {
      id: "default",
      name: "Default",
      posture: "",
      slots: { "right-pane": [ref] },
      cliLayout: "default",
      chrome: {},
    },
  });
  useViewerStore.setState({ rightPaneOpen: false, rightPaneLayout: defaultRightPaneLayout() });
});
it("reveals the chosen rejected dashboard and delivers the intent so its fallback can use it", () => {
  revealSlot("right-pane", { surface: "inbox", intent: { conversation: "#qa" } });
  expect(useViewerStore.getState().rightPaneOpen).toBe(true);
  expect(usePaneStore.getState().pendingIntents[INBOX_PANEL_ID]).toEqual({
    conversation: "#qa",
    focusComposer: true,
    focusList: false,
  });
});
it("opens the listed Inbox for a legacy choice and keeps native Notes", () => {
  useDashboardProfileStore.setState({
    profile: { ...useDashboardProfileStore.getState().profile!, slots: { "right-pane": "native" } },
  });
  revealSlot("right-pane", { surface: "inbox" });
  expect(useViewerStore.getState().rightPaneOpen).toBe(true);
  revealSlot("right-pane", { surface: "inbox" });
  expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  revealSlot("right-pane", { surface: "notes" });
  expect(
    useViewerStore
      .getState()
      .rightPaneLayout.sections.some((s) => s.group.activePanelId === SCRATCH_PANEL_ID),
  ).toBe(true);
});
it("explicit dashboard wins over the profile and stale team listings cannot select a dashboard", () => {
  expect(
    resolveSlot("right-pane", { dashboard: "pane:acme:dev/other", surface: "inbox" }).panelId,
  ).toBe("pane:acme:dev/other");
  usePaneStore.setState({ teamKey: "acme:old" });
  expect(resolveSlot("right-pane", { surface: "inbox" }).dashboard).toBeUndefined();
});

it("keeps a selected arbitrary-id dashboard and its surface after a normal deletion", () => {
  const current = usePaneStore.getState().listing!;
  const pane = {
    ...current.panes[0],
    id: "triage",
    status: "ready" as const,
    panelId: "pane:acme:dev/triage",
    dashboardRef: { ...ref, id: "triage" },
  };
  usePaneStore.getState().setListing("acme:dev", { ...current, panes: [pane] });
  useDashboardProfileStore.setState({
    profile: {
      ...useDashboardProfileStore.getState().profile!,
      slots: { "right-pane": [pane.dashboardRef] },
    },
  });
  usePaneStore.getState().setListing("acme:dev", { ...current, panes: [] });
  expect(resolveSlot("right-pane", { surface: "inbox" }).dashboard?.panelId).toBe(pane.panelId);
  revealSlot("right-pane", { surface: "inbox" });
  expect(
    useViewerStore
      .getState()
      .rightPaneLayout.sections.some((s) => s.group.activePanelId === INBOX_PANEL_ID),
  ).toBe(true);
});

it("keeps surface defaults with unresolved choices and warns once for missing Notes", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const choices = ["missing-inbox", "missing-notes"].map((id) => ({ ...ref, id }));
  useDashboardProfileStore.setState({
    profile: { ...useDashboardProfileStore.getState().profile!, slots: { "right-pane": choices } },
  });
  expect(resolveSlot("right-pane", { surface: "inbox" }).dashboard?.dashboardRef).toEqual(ref);
  expect(resolveSlot("right-pane", { surface: "notes" }).dashboard).toBeUndefined();
  resolveSlot("right-pane", { surface: "notes" });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain("missing-inbox");
  expect(warn.mock.calls[0][0]).toContain("missing-notes");
  warn.mockRestore();
});

it("defaults to the listed inbox only when the right-pane profile has no choice", () => {
  useDashboardProfileStore.setState({ profile: null });
  expect(resolveSlot("right-pane", { surface: "inbox" }).dashboard?.panelId).toBe(
    "pane:acme:dev/inbox",
  );
  useDashboardProfileStore.setState({
    profile: {
      id: "default",
      name: "Default",
      posture: "",
      slots: { "right-pane": "native" },
      cliLayout: "default",
      chrome: {},
    },
  });
  expect(resolveSlot("right-pane", { surface: "inbox" }).dashboard?.panelId).toBe(
    "pane:acme:dev/inbox",
  );
});
async function dockFrame(dashboard: string) {
  const { registerFrame, markFrameReady } =
    await import("@/features/dashboard/lib/frame-lifecycle");
  const element = document.createElement("iframe");
  const focus = vi.spyOn(element, "focus");
  const unregister = registerFrame({
    frameId: "dock-frame",
    dashboard,
    panelId: "slot:dock",
    slotId: "dock",
    element,
    post: () => {},
    hide: () => {},
  });
  return { focus, unregister, ready: () => markFrameReady("dock-frame") };
}
function showDock() {
  useViewerStore.setState({
    layoutMode: "split",
    terminalVisible: true,
    workspacePanelCollapsed: false,
  } as never);
  const list = document.createElement("div");
  list.id = "agents-list-acme_dev";
  list.innerHTML = `<div class="ag-scroll"><button>worker</button></div>`;
  document.body.append(list);
  return list;
}
it("reveals the dock like the tray's Agents control and focuses the chosen page", async () => {
  const revealTerminalInPlace = vi.fn(() => useViewerStore.setState({ terminalVisible: true }));
  useViewerStore.setState({
    layoutMode: "split",
    terminalVisible: false,
    workspacePanelCollapsed: true,
    revealTerminalInPlace,
  } as never);
  revealSlot("dock");
  expect(revealTerminalInPlace).toHaveBeenCalled();
  expect(useViewerStore.getState().workspacePanelCollapsed).toBe(false);
  // A chosen dock dashboard takes focus once its page is ready.
  const agents = { scope: "team" as const, org: "acme", team: "dev", id: "agents" };
  useDashboardProfileStore.setState({
    profile: { ...useDashboardProfileStore.getState().profile!, slots: { dock: agents } },
  });
  const frame = await dockFrame("agents");
  try {
    revealSlot("dock", { focus: true });
    expect(frame.focus).not.toHaveBeenCalled();
    frame.ready();
    expect(frame.focus).toHaveBeenCalled();
  } finally {
    frame.unregister();
  }
});
it("focuses the built-in HTML agent list when no dock dashboard is chosen", async () => {
  const list = showDock();
  const frame = await dockFrame("agent-list");
  try {
    revealSlot("dock", { focus: true });
    frame.ready();
    expect(frame.focus).toHaveBeenCalled();
    expect(document.activeElement).not.toBe(list.querySelector("button"));
  } finally {
    frame.unregister();
    list.remove();
  }
});
it("focuses the classic Agents list when the dock is set to it", () => {
  useDashboardProfileStore.setState({
    profile: { ...useDashboardProfileStore.getState().profile!, slots: { dock: "native" } },
  });
  expect(resolveSlot("dock", { surface: "agent-list" })).toMatchObject({
    dashboard: undefined,
    panelId: null,
    native: { entry: "component", label: "Agents list" },
  });
  const list = showDock();
  try {
    revealSlot("dock", { focus: true });
    expect(document.activeElement).toBe(list.querySelector("button"));
  } finally {
    list.remove();
  }
});

const choices = [
  "implicit",
  "native",
  "inbox",
  "notes",
  "both",
  "classic-inbox",
  "classic-notes",
] as const;
it.each(
  choices.flatMap((prior) =>
    ["inbox", "notes"].flatMap((surface) =>
      [true, false].map((enabled) => ({ prior, surface, enabled })),
    ),
  ),
)(
  "keeps the other effective surface for $prior when $surface enabled=$enabled",
  async ({ prior, surface, enabled }) => {
    const notes = { ...ref, id: "journal" };
    const initial = usePaneStore.getState().listing!;
    usePaneStore.setState({
      listing: {
        ...initial,
        panes: [
          { ...initial.panes[0], status: "ready" },
          {
            ...initial.panes[0],
            id: "journal",
            surface: "notes",
            panelId: "pane:acme:dev/journal",
            dashboardRef: notes,
            status: "ready",
          },
        ],
      },
    });
    const choice =
      prior === "implicit" || prior.startsWith("classic-")
        ? undefined
        : prior === "native"
          ? "native"
          : prior === "both"
            ? [ref, notes]
            : prior === "inbox"
              ? [ref]
              : [notes];
    useDashboardProfileStore.setState({
      profile: {
        ...useDashboardProfileStore.getState().profile!,
        slots: choice === undefined ? {} : { "right-pane": choice },
        rightPaneSurfaces: prior.startsWith("classic-")
          ? { [prior.slice("classic-".length)]: "native" }
          : {},
      },
    });
    const other = surface === "inbox" ? "notes" : "inbox";
    const before = resolveSlot("right-pane", { surface: other }).panelId;
    expect(!!resolveSlot("right-pane", { surface: other }).dashboard).toBe(
      other === "inbox" || (prior !== "native" && prior !== `classic-${other}`),
    );
    await setSurfaceDashboard("acme", surface, surface === "inbox" ? ref : notes, enabled);
    expect(resolveSlot("right-pane", { surface: other }).panelId).toBe(before);
    expect(!!resolveSlot("right-pane", { surface }).dashboard).toBe(surface === "inbox" || enabled);
    await setSurfaceDashboard("acme", surface, surface === "inbox" ? ref : notes, !enabled);
    expect(resolveSlot("right-pane", { surface: other }).panelId).toBe(before);
    expect(!!resolveSlot("right-pane", { surface }).dashboard).toBe(
      surface === "inbox" || !enabled,
    );
  },
);

it.each(["implicit", "classic", "legacy-native"])(
  "resolves the listed Notes with %s choice",
  (choice) => {
    const initial = usePaneStore.getState().listing!;
    usePaneStore.setState({
      listing: {
        ...initial,
        panes: [
          ...initial.panes,
          {
            ...initial.panes[0],
            id: "notes",
            surface: "notes",
            panelId: "pane:acme:dev/notes",
            dashboardRef: { ...ref, id: "notes" },
          },
        ],
      },
    });
    useDashboardProfileStore.setState({
      profile: {
        ...useDashboardProfileStore.getState().profile!,
        slots: choice === "legacy-native" ? { "right-pane": "native" } : {},
        rightPaneSurfaces: choice === "classic" ? { notes: "native" } : {},
      },
    });
    expect(resolveSlot("right-pane", { surface: "notes" }).panelId).toBe(
      choice === "implicit" ? "pane:acme:dev/notes" : SCRATCH_PANEL_ID,
    );
    if (choice === "implicit") {
      revealSlot("right-pane", { surface: "notes", intent: { noteId: "first-note" } });
      expect(usePaneStore.getState().pendingIntents["pane:acme:dev/notes"]).toMatchObject({
        noteId: "first-note",
      });
      usePaneStore.setState({ teamKey: "acme:previous" });
      expect(resolveSlot("right-pane", { surface: "notes" }).dashboard).toBeUndefined();
    }
  },
);

it("with no choice, Notes opens the first listed Notes pane: a team fork before the built-in", () => {
  const initial = usePaneStore.getState().listing!;
  const fork = { ...ref, id: "notes" };
  const builtin = { scope: "built-in" as const, org: ref.org, id: "notes" };
  const notes = (dashboardRef: DashboardRef, panelId: string) => ({
    ...initial.panes[0],
    id: "notes",
    surface: "notes",
    status: "ready" as const,
    panelId,
    dashboardRef,
    declaration: { slots: ["right-pane"], surface: "notes", capabilities: [] },
  });
  // The listing orders layers team, private, then built-in; both are right-pane eligible.
  usePaneStore.setState({
    listing: {
      ...initial,
      panes: [notes(fork, "pane:acme:dev/notes"), notes(builtin, "pane:private:acme/notes")],
    },
  });
  useDashboardProfileStore.setState({
    profile: { ...useDashboardProfileStore.getState().profile!, slots: {} },
  });
  expect(dashboardSelected(fork)).toBe(true);
  expect(dashboardSelected(builtin)).toBe(false);
  expect(resolveSlot("right-pane", { surface: "notes" }).panelId).toBe("pane:acme:dev/notes");
});

it.each(["outside-team", "parent-team", "private", "installed", "built-in"])(
  "resolves an unlisted %s Notes choice and recovers when listed",
  (kind) => {
    const initial = usePaneStore.getState().listing!;
    const listed = {
      ...initial.panes[0],
      surface: "notes",
      dashboardRef: { ...ref, id: "notes" },
      panelId: "pane:acme:dev/notes",
    };
    const selected: DashboardRef =
      kind === "outside-team" || kind === "parent-team"
        ? { ...ref, team: kind === "outside-team" ? "other" : "parent", id: "notes" }
        : {
            scope: kind === "built-in" ? "built-in" : "private",
            org: ref.org,
            id: "chosen-notes",
            ...(kind === "installed" ? { installedFrom: listed.dashboardRef } : {}),
          };
    usePaneStore.setState({ listing: { ...initial, chain: ["dev", "parent"], panes: [listed] } });
    useDashboardProfileStore.setState({
      profile: {
        ...useDashboardProfileStore.getState().profile!,
        slots: {},
        rightPaneSurfaces: { notes: selected },
      },
    });
    expect(resolveSlot("right-pane", { surface: "notes" }).dashboard?.dashboardRef).toEqual(
      kind === "outside-team" ? listed.dashboardRef : undefined,
    );
    if (kind === "outside-team") return;
    usePaneStore.setState({
      listing: {
        ...initial,
        chain: ["dev", "parent"],
        panes: [
          listed,
          {
            ...listed,
            id: selected.id,
            dashboardRef: selected,
            panelId: "chosen",
            // A built-in goes only to the slots it declares.
            declaration: { slots: ["right-pane"], surface: "notes", capabilities: [] },
          },
        ],
      },
    });
    expect(resolveSlot("right-pane", { surface: "notes" }).dashboard?.dashboardRef).toEqual(
      selected,
    );
  },
);

it("reveals file-nav through its own collapse state without opening the right pane", () => {
  useViewerStore.setState({ navCollapsed: { "acme:dev": true }, rightPaneOpen: false });
  revealSlot("file-nav");
  expect(useViewerStore.getState().navCollapsed["acme:dev"]).toBe(false);
  expect(useViewerStore.getState().rightPaneOpen).toBe(false);
});
it("offers a right-pane panel only for panes that declare the right pane (or declare nothing)", () => {
  const pane = (id: string, slots?: string[]) =>
    ({
      id,
      title: id,
      scope: "team",
      team: "dev",
      path: `/p/${id}.html`,
      panesDir: "/p",
      panelId: `pane:acme:dev/${id}`,
      declaration: slots ? { slots, capabilities: [] } : undefined,
    }) as never;
  const defs = paneDefinitions(
    "acme",
    "dev",
    {
      contentRoot: "/ctx",
      chain: [],
      panes: [pane("board", ["right-pane", "dock"]), pane("agent-list", ["dock"]), pane("plain")],
    },
    defaultRightPaneLayout(),
  );
  expect(defs.map((d) => d.id)).toEqual(["pane:acme:dev/board", "pane:acme:dev/plain"]);
});

it("never offers a Notes pane beside classic Notes: Settings chooses between them", () => {
  const notes = {
    id: "notes",
    title: "Notes",
    scope: "private",
    path: "/builtin/notes.html",
    panesDir: "/builtin",
    panelId: "pane:private:acme/notes",
    surface: "notes",
    dashboardRef: { scope: "built-in", org: "acme", id: "notes" },
    declaration: { slots: ["right-pane"], surface: "notes", capabilities: [] },
  } as never;
  const defs = paneDefinitions(
    "acme",
    "dev",
    { contentRoot: "/ctx", chain: [], panes: [notes] },
    defaultRightPaneLayout(),
  );
  expect(defs).toEqual([
    expect.objectContaining({ id: "pane:private:acme/notes", offerable: false }),
  ]);
});

it.each(["right-pane", "dock", "file-nav"] as const)(
  "tab-only built-ins are ineligible for %s, including saved placements",
  (slot) => {
    const pane = {
      id: "tab-only",
      title: "Tab only",
      scope: "private",
      path: "/builtin/tab-only.html",
      panesDir: "/builtin",
      panelId: "pane:private:acme/tab-only",
      dashboardRef: { scope: "built-in", org: "acme", id: "tab-only" },
      declaration: { slots: [], capabilities: [] },
    } as const;
    expect(declaresSlot(pane as never, slot)).toBe(false);
    const layout = {
      sections: [
        {
          id: "saved",
          group: { panelIds: [pane.panelId], activePanelId: pane.panelId },
          collapsed: false,
          size: 1,
        },
      ],
    };
    usePaneStore.setState({ knownEntries: { [pane.panelId]: pane as never } });
    expect(
      paneDefinitions(
        "acme",
        "dev",
        { contentRoot: "/ctx", chain: [], panes: [pane as never] },
        layout,
      ).map((row) => row.id),
    ).not.toContain(pane.panelId);
  },
);

describe("with the right slot on, the right pane's surfaces open as tiles", () => {
  beforeEach(() => {
    tiles.open.mockClear();
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
  });
  afterEach(() => {
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });

  it("an agent's Inbox open leaves the person typing in a tile where they are", () => {
    const typing = document.body.appendChild(document.createElement("input"));
    typing.focus();
    try {
      asAgent(() =>
        revealSlot("right-pane", { surface: "inbox", intent: { conversation: "#qa" } }),
      );
      expect(tiles.open).toHaveBeenCalledWith("acme:dev", "inbox:acme");
      expect(usePaneStore.getState().pendingIntents["tile:inbox:acme"]).toEqual({
        conversation: "#qa",
        focusComposer: false,
        focusList: false,
      });
    } finally {
      typing.remove();
    }
  });

  it("the Inbox opens as the org's Inbox tile, with the intent passed on", () => {
    revealSlot("right-pane", { surface: "inbox", intent: { conversation: "#qa" } });
    expect(tiles.open).toHaveBeenCalledWith("acme:dev", "inbox:acme");
    expect(usePaneStore.getState().pendingIntents["tile:inbox:acme"]).toEqual({
      conversation: "#qa",
      focusComposer: true,
      focusList: false,
    });
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });

  it("the Inbox with no intent opens each time, never toggling a pane", () => {
    revealSlot("right-pane", { surface: "inbox" });
    revealSlot("right-pane", { surface: "inbox" });
    expect(tiles.open).toHaveBeenCalledTimes(2);
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });

  it("Notes opens the note the intent names as its own tab, with its heading", () => {
    revealSlot("right-pane", { surface: "notes", intent: { noteId: "n-1", heading: "plan" } });
    expect(openNoteTile).toHaveBeenCalledWith("acme:dev", { id: "n-1", heading: "plan" });
    revealSlot("right-pane", { surface: "notes" });
    expect(openNoteTile).toHaveBeenLastCalledWith("acme:dev", {});
    expect(tiles.open).not.toHaveBeenCalled();
    expect(usePaneStore.getState().pendingIntents["tile:notes:scratch"]).toBeUndefined();
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });

  it("a pane with a dashboard opens as its dashboard tile", () => {
    revealSlot("right-pane", { dashboard: "pane:acme:dev/inbox" });
    expect(tiles.open).toHaveBeenCalledWith("acme:dev", "dashboard:team:acme:dev/inbox");
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });

  it("a pane no tile shows opens nothing, and never the right pane", () => {
    revealSlot("right-pane", { dashboard: "pane:acme:dev/gone" });
    expect(tiles.open).not.toHaveBeenCalled();
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });
});
