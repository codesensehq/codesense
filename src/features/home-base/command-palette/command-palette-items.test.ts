// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import { STORY_DASHBOARD_ACTION_ID } from "@/features/dashboard/lib/story-dashboard-action-id";
import type { Team } from "@/shared/types/domain";

import {
  buildEpicFileItems,
  buildStaticItems,
  CP_TIER,
  decodeSelection,
  dispatchSelection,
  encodeSelection,
  type CommandPaletteHandlers,
  type CommandPaletteSelection,
} from "./command-palette-items";

function team(name: string, repos: Array<[string, string]> = []): Team {
  return {
    name,
    source_repos: repos.map(([owner, repo]) => ({ owner, repo })),
  };
}

describe("encode/decode round-trip", () => {
  const cases: CommandPaletteSelection[] = [
    { kind: "team", teamName: "Platform Team" }, // name with a space
    { kind: "repo", teamName: "web app", owner: "acme", repo: "web-ui" },
    { kind: "epic", teamName: "core", filePath: "/root/_team/core/content/epic-1/epic-1.md" },
    { kind: "account", userId: 683658 },
    { kind: "create-team" },
    { kind: "attach-repo" },
    { kind: "open-foreman" },
    { kind: "open-shortcuts" },
    { kind: "open-routines" },
    { kind: "open-agents" },
    { kind: "open-setup" },
    { kind: "open-scratch-space" },
    { kind: "add-machine" },
    { kind: "window", label: "pane-1" },
  ];
  it.each(cases)("survives %o", (sel) => {
    expect(decodeSelection(encodeSelection(sel))).toEqual(sel);
  });

  it("returns null for an unrecognized or malformed id", () => {
    expect(decodeSelection("bogus")).toBeNull(); // unknown kind
    expect(decodeSelection("team")).toBeNull(); // known kind, missing payload
    // account kind with a non-numeric user id → rejected by the finite guard.
    expect(decodeSelection(encodeSelection({ kind: "account", userId: NaN }))).toBeNull();
  });
});

describe("buildStaticItems", () => {
  const inputs = {
    teams: [team("alpha", [["acme", "web"]]), team("bravo", [])],
    accounts: [{ userId: 1, label: "octocat" }],
    recentEpics: [
      { teamName: "alpha", fullPath: "/r/_team/alpha/content/e/e.md", relativePath: "e/e.md" },
    ],
    canAttach: true,
    canAddMachine: false,
    routineRunsWaiting: 0,
  };

  it("offers Add machine whenever it can run, and never a machine switch", () => {
    const labels = (i: typeof inputs) => buildStaticItems(i).map((x) => x.label);
    expect(labels(inputs)).not.toContain("Add machine…");
    const withRegistry = labels({ ...inputs, canAddMachine: true });
    expect(withRegistry).toContain("Add machine…");
    expect(withRegistry).not.toContain("Switch machine…");
  });

  it("indexes every team passed (curation is the caller's concern — G1/AC-2)", () => {
    // A curated-out team is passed here the same as any other; the builder must
    // not drop it. (The mount guarantees it passes org.teams, not visibleTeams.)
    const items = buildStaticItems({ ...inputs, teams: [team("shown"), team("hidden")] });
    const teamIds = items
      .map((i) => decodeSelection(i.id))
      .filter((s) => s?.kind === "team")
      .map((s) => (s as { teamName: string }).teamName);
    expect(teamIds).toEqual(["shown", "hidden"]);
  });

  it("offers no team and no Create team when teams are off, keeping the repos", () => {
    const kinds = buildStaticItems({ ...inputs, offerTeams: false }).map(
      (i) => decodeSelection(i.id)?.kind,
    );
    expect(kinds).not.toContain("team");
    expect(kinds).not.toContain("create-team");
    expect(kinds).toContain("repo");
  });

  it("dedupes source repos by owner/repo", () => {
    const items = buildStaticItems({
      ...inputs,
      teams: [
        team("alpha", [
          ["acme", "web"],
          ["acme", "web"],
          ["acme", "api"],
        ]),
      ],
    });
    const repos = items.filter((i) => decodeSelection(i.id)?.kind === "repo");
    expect(repos).toHaveLength(2);
  });

  it("emits create-team, attach-repo, and per-account switch actions", () => {
    const items = buildStaticItems(inputs);
    const kinds = items.map((i) => decodeSelection(i.id)?.kind);
    expect(kinds).toContain("create-team");
    expect(kinds).toContain("attach-repo");
    expect(kinds).toContain("account");
  });

  it("omits the attach-repo action when nothing can be attached", () => {
    const items = buildStaticItems({ ...inputs, canAttach: false });
    expect(items.some((i) => decodeSelection(i.id)?.kind === "attach-repo")).toBe(false);
  });

  it("always offers the keyboard-shortcuts launcher (OC-17 — the surface is global)", () => {
    const withTeam = buildStaticItems(inputs);
    const noTeam = buildStaticItems({ ...inputs, canAttach: false });
    const shortcuts = withTeam.find((i) => decodeSelection(i.id)?.kind === "open-shortcuts");
    expect(shortcuts?.label).toBe("View keyboard shortcuts…");
    expect(shortcuts?.tier).toBe(CP_TIER.action);
    expect(noTeam.some((i) => decodeSelection(i.id)?.kind === "open-shortcuts")).toBe(true);
  });

  it("always offers the Foreman, right before the attach-repo action", () => {
    const items = buildStaticItems(inputs);
    const kinds = items.map((i) => decodeSelection(i.id)?.kind);
    const at = kinds.indexOf("open-foreman");
    expect(items[at]?.label).toBe("Foreman");
    expect(items[at]?.tier).toBe(CP_TIER.action);
    expect(kinds[at + 1]).toBe("attach-repo");
    const noTeam = buildStaticItems({ ...inputs, canAttach: false });
    expect(noTeam.some((i) => decodeSelection(i.id)?.kind === "open-foreman")).toBe(true);
  });

  it("marks the Foreman row only while its mail waits", () => {
    const row = (waiting: boolean) =>
      buildStaticItems({ ...inputs, foremanMailWaiting: waiting }).find(
        (i) => decodeSelection(i.id)?.kind === "open-foreman",
      );
    expect(row(false)?.waiting).toBe(false);
    expect(row(true)?.waiting).toBe(true);
    expect(row(true)?.sublabel).toContain("mail waiting");
  });

  it("always offers the Scratch space (SLW-PT-21)", () => {
    const item = buildStaticItems({ ...inputs, canAttach: false }).find(
      (i) => decodeSelection(i.id)?.kind === "open-scratch-space",
    );
    expect(item?.label).toBe("Private");
    expect(item?.tier).toBe(CP_TIER.action);
  });

  it("always offers Schedule (routines live in the Agents tab), carrying the waiting-runs count only above zero", () => {
    const routines = (n: number) =>
      buildStaticItems({ ...inputs, canAttach: false, routineRunsWaiting: n }).find(
        (i) => decodeSelection(i.id)?.kind === "open-routines",
      );
    expect(routines(0)?.label).toBe("Schedule");
    expect(routines(0)?.sublabel).toBe("action · routines, schedule, timers");
    expect(routines(1)?.sublabel).toBe("action · routines, schedule, timers · 1 run waiting");
    expect(routines(2)?.sublabel).toBe("action · routines, schedule, timers · 2 runs waiting");
    expect(routines(2)?.tier).toBe(CP_TIER.action);
  });

  it("always offers Agents", () => {
    const agents = buildStaticItems({ ...inputs, canAttach: false }).find(
      (i) => decodeSelection(i.id)?.kind === "open-agents",
    );
    expect(agents?.label).toBe("Agents");
    expect(agents?.tier).toBe(CP_TIER.action);
  });

  it.each([true, false])(
    "always offers Story dashboard right after Agents, with or without a team (canAttach %s)",
    (canAttach) => {
      const items = buildStaticItems({ ...inputs, canAttach });
      const row = items.find((i) => i.label === "Story dashboard");
      expect(row?.tier).toBe(CP_TIER.action);
      expect(row?.sublabel).toBe("action · open the focused story's dashboard");
      expect(decodeSelection(row!.id)).toEqual({
        kind: "command",
        actionId: STORY_DASHBOARD_ACTION_ID,
      });
      const agents = items.findIndex((i) => decodeSelection(i.id)?.kind === "open-agents");
      expect(items.indexOf(row!)).toBe(agents + 1);
    },
  );

  it("shows the Story dashboard chord only when one is bound", () => {
    const row = (storyDashboardChord?: string) =>
      buildStaticItems({ ...inputs, storyDashboardChord }).find(
        (i) => i.label === "Story dashboard",
      );
    expect(row("Ctrl+Alt+D")?.chord).toBe("Ctrl+Alt+D");
    expect(row("")?.chord).toBeUndefined();
    expect(row()?.chord).toBeUndefined();
  });

  it("always offers Set up CodeSense as an action", () => {
    const setup = buildStaticItems({ ...inputs, canAttach: false }).find(
      (i) => decodeSelection(i.id)?.kind === "open-setup",
    );
    expect(setup?.label).toBe("Set up CodeSense");
    expect(setup?.tier).toBe(CP_TIER.action);
  });

  it("offers no widget gallery — custom panes are opened by name", () => {
    const labels = buildStaticItems(inputs).map((i) => i.label);
    expect(labels.some((l) => /widget/i.test(l))).toBe(false);
  });

  it("gives recent files the object tier without changing empty-query insertion order", () => {
    const items = buildStaticItems(inputs);
    const recent = items.find((i) => decodeSelection(i.id)?.kind === "epic")!;
    const action = items.find((i) => decodeSelection(i.id)?.kind === "create-team")!;
    const object = items.find((i) => decodeSelection(i.id)?.kind === "team")!;
    expect(recent.tier).toBe(object.tier);
    expect(action.tier).toBeLessThan(object.tier!);
    expect(items.indexOf(recent)).toBeLessThan(items.indexOf(action));
    expect(items.indexOf(action)).toBeLessThan(items.indexOf(object));
  });
});

describe("buildEpicFileItems", () => {
  const entries = [
    {
      teamName: "alpha",
      name: "epic-1.md",
      relativePath: "e1/epic-1.md",
      fullPath: "/r/e1/epic-1.md",
    },
    {
      teamName: "alpha",
      name: "epic-2.md",
      relativePath: "e2/epic-2.md",
      fullPath: "/r/e2/epic-2.md",
    },
  ];

  it("builds one object-tier item per file", () => {
    const items = buildEpicFileItems(entries, new Set());
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.tier === CP_TIER.object)).toBe(true);
  });

  it("excludes files already present as recent rows (no double-listing — R2)", () => {
    const recentId = encodeSelection({
      kind: "epic",
      teamName: "alpha",
      filePath: "/r/e1/epic-1.md",
    });
    const items = buildEpicFileItems(entries, new Set([recentId]));
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe("epic-2.md");
  });

  it("collapses duplicate paths within the walk", () => {
    const items = buildEpicFileItems([entries[0], entries[0]], new Set());
    expect(items).toHaveLength(1);
  });
});

describe("dispatchSelection", () => {
  function handlers(): CommandPaletteHandlers & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      openTeam: (t) => calls.push(`openTeam:${t}`),
      attachRepo: (t) => calls.push(`attachRepo:${t}`),
      openEpicFile: (t, f) => calls.push(`openEpicFile:${t}:${f}`),
      switchAccount: (id) => calls.push(`switchAccount:${id}`),
      createTeam: () => calls.push("createTeam"),
      openPane: (id) => calls.push(`openPane:${id}`),
      runCommand: (id) => calls.push(`runCommand:${id}`),
      openShortcuts: () => calls.push("openShortcuts"),
      openRoutines: () => calls.push("openRoutines"),
      openAgents: () => calls.push("openAgents"),
      openSetup: () => calls.push("openSetup"),
      openScratchSpace: () => calls.push("openScratchSpace"),
      newNamedWorkspace: () => calls.push("newNamedWorkspace"),
      openForeman: () => calls.push("openForeman"),
      addMachine: () => calls.push("addMachine"),
      focusWindow: (label) => calls.push(`focusWindow:${label}`),
      openInNewWindow: (railKey) => calls.push(`openInNewWindow:${railKey ?? "home"}`),
    };
  }

  it("routes each object/action kind to the matching existing handler (AC-5)", () => {
    const h = handlers();
    dispatchSelection(encodeSelection({ kind: "team", teamName: "alpha" }), h, null);
    dispatchSelection(
      encodeSelection({ kind: "repo", teamName: "alpha", owner: "a", repo: "b" }),
      h,
      null,
    );
    dispatchSelection(
      encodeSelection({ kind: "epic", teamName: "alpha", filePath: "/x.md" }),
      h,
      null,
    );
    dispatchSelection(encodeSelection({ kind: "account", userId: 7 }), h, null);
    dispatchSelection(encodeSelection({ kind: "create-team" }), h, null);
    dispatchSelection(encodeSelection({ kind: "add-machine" }), h, null);
    expect(h.calls).toEqual([
      "openTeam:alpha",
      "attachRepo:alpha",
      "openEpicFile:alpha:/x.md",
      "switchAccount:7",
      "createTeam",
      "addMachine",
    ]);
  });

  it("offers each custom right pane as an Open pane row that reveals its panel", () => {
    const items = buildStaticItems({
      teams: [],
      accounts: [],
      recentEpics: [],
      canAttach: false,
      canAddMachine: false,
      routineRunsWaiting: 0,
      panes: [
        { panelId: "pane:acme/api:backend/board", title: "Board", layer: "backend" },
        { panelId: "pane:private:acme/api/board", title: "Board · Private", layer: "Private" },
      ],
    });
    const rows = items.filter((i) => i.label.startsWith("Open pane: "));
    expect(rows.map((r) => [r.label, r.sublabel])).toEqual([
      ["Open pane: Board", "pane · backend"],
      ["Open pane: Board · Private", "pane · Private"],
    ]);
    const h = handlers();
    expect(dispatchSelection(rows[1].id, h, null)).toBe(true);
    expect(h.calls).toEqual(["openPane:pane:private:acme/api/board"]);
  });

  it("routes the keyboard-shortcuts launcher to its handler (OC-17)", () => {
    const h = handlers();
    expect(dispatchSelection("open-shortcuts", h, null)).toBe(true);
    expect(h.calls).toEqual(["openShortcuts"]);
  });

  it("routes the Scratch space entry to its opener (SLW-PT-21)", () => {
    const h = handlers();
    expect(dispatchSelection("open-scratch-space", h, null)).toBe(true);
    expect(h.calls).toEqual(["openScratchSpace"]);
  });

  it("routes New workspace to its opener, listed only while tiles can open one", () => {
    const h = handlers();
    expect(dispatchSelection("new-named-workspace", h, null)).toBe(true);
    expect(h.calls).toEqual(["newNamedWorkspace"]);
    const base = {
      teams: [],
      accounts: [],
      recentEpics: [],
      canAttach: false,
      canAddMachine: false,
      routineRunsWaiting: 0,
    };
    const ids = (on: boolean) =>
      buildStaticItems({ ...base, canNewWorkspace: on }).map((item) => item.id);
    expect(ids(true)).toContain("new-named-workspace");
    expect(ids(false)).not.toContain("new-named-workspace");
  });

  it("lists one Open in New Window row per entry, with no chord, each routed to its file", () => {
    const items = buildStaticItems({
      teams: [],
      accounts: [],
      recentEpics: [],
      canAttach: false,
      canAddMachine: false,
      routineRunsWaiting: 0,
      openInNewWindow: [
        { railKey: " group:g1", name: "Morning triage" },
        { railKey: null, name: "Home" },
      ],
    }).filter((item) => item.id.startsWith("open-in-new-window"));
    expect(items.map((item) => item.label)).toEqual([
      "Open Morning triage in New Window",
      "Open Home in New Window",
    ]);
    expect(items.every((item) => item.chord === undefined)).toBe(true);
    const h = handlers();
    for (const item of items) expect(dispatchSelection(item.id, h, null)).toBe(true);
    expect(h.calls).toEqual(["openInNewWindow: group:g1", "openInNewWindow:home"]);
    expect(
      buildStaticItems({
        teams: [],
        accounts: [],
        recentEpics: [],
        canAttach: false,
        canAddMachine: false,
        routineRunsWaiting: 0,
      }).some((item) => item.id.startsWith("open-in-new-window")),
    ).toBe(false);
  });

  it("routes the Foreman entry to its opener", () => {
    const h = handlers();
    expect(dispatchSelection("open-foreman", h, null)).toBe(true);
    expect(h.calls).toEqual(["openForeman"]);
  });

  it("routes the Routines entry to its opener", () => {
    const h = handlers();
    expect(dispatchSelection("open-routines", h, null)).toBe(true);
    expect(h.calls).toEqual(["openRoutines"]);
  });

  it("routes the Agents entry to its opener", () => {
    const h = handlers();
    expect(dispatchSelection("open-agents", h, null)).toBe(true);
    expect(h.calls).toEqual(["openAgents"]);
  });

  it("runs the story dashboard action when its row is picked", () => {
    const h = handlers();
    const row = buildStaticItems({
      teams: [],
      accounts: [],
      recentEpics: [],
      canAttach: false,
      canAddMachine: false,
      routineRunsWaiting: 0,
    }).find((i) => i.label === "Story dashboard")!;
    expect(dispatchSelection(row.id, h, null)).toBe(true);
    expect(h.calls).toEqual([`runCommand:${STORY_DASHBOARD_ACTION_ID}`]);
  });

  it("routes the Set up CodeSense entry to its opener", () => {
    const h = handlers();
    expect(dispatchSelection("open-setup", h, null)).toBe(true);
    expect(h.calls).toEqual(["openSetup"]);
  });

  it("routes the generic attach-repo action to the injected target team", () => {
    const h = handlers();
    expect(dispatchSelection("attach-repo", h, "bravo")).toBe(true);
    expect(h.calls).toEqual(["attachRepo:bravo"]);
  });

  it("no-ops the generic attach-repo action when there is no target team", () => {
    const h = handlers();
    expect(dispatchSelection("attach-repo", h, null)).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("returns false and calls nothing for an unrecognized id", () => {
    const h = handlers();
    const spy = vi.fn();
    expect(dispatchSelection("garbage", h, "alpha")).toBe(false);
    expect(h.calls).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("dashboard commands", () => {
  const Icon = () => null;
  const base = {
    teams: [],
    accounts: [],
    recentEpics: [],
    canAttach: false,
    canAddMachine: false,
    routineRunsWaiting: 0,
  };

  it("lists each active command with its dashboard, icon and chord, and runs it on pick", () => {
    const actionId = "dashboard:team:acme:core/inbox/archive";
    const items = buildStaticItems({
      ...base,
      commands: [
        { actionId, label: "Archive thread", dashboardTitle: "Inbox", icon: Icon, chord: "⌘⇧E" },
        { actionId: `${actionId}-2`, label: "Reply", dashboardTitle: "Inbox", chord: "" },
      ],
    });
    const archive = items.find((i) => i.label === "Archive thread")!;
    expect(archive).toMatchObject({
      sublabel: "Inbox",
      tier: CP_TIER.action,
      icon: Icon,
      chord: "⌘⇧E",
    });
    expect(items.find((i) => i.label === "Reply")!.chord).toBeUndefined();
    const calls: string[] = [];
    const ran = dispatchSelection(
      archive.id,
      { runCommand: (id: string) => calls.push(id) } as unknown as CommandPaletteHandlers,
      null,
    );
    expect(ran).toBe(true);
    expect(calls).toEqual([actionId]);
  });
});
