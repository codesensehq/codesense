// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetPlatformCaps, setPlatformCaps } from "@/shared/lib/__test-utils__/platform-caps";

import {
  ROW_POPUP_ALLOWED,
  SETTINGS_TAB_BLOCKED,
  SETTINGS_TAB_WORKSPACE_ALLOWED,
  isDispatchable,
  NEEDS_WORKSPACE,
  unavailableHere,
  type DispatchGateState,
} from "./is-dispatchable";
import { SHORTCUT_ACTIONS, resolveBindings, type ShortcutAction } from "./registry";

// With tiles on and a tile to act on, so the tile-only keys dispatch too (their flag-off gate is
// in the tile keys test).
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => true,
  actingTabTileOf: () => "tile",
}));

// The window moves need an item to act on in this window, which this state doesn't hold
// (`move-item.test.ts` pins that gate).
const ITEM_GATED = new Set([
  "window.move-item-to-new-window",
  "window.move-item-to-main",
  "window.close-item",
]);
// The team entry points and the right pane's full screen fire only with tiles off, which this
// state isn't (`panel-menu.test.ts` and `registry.pane-full-screen.test.ts` pin those gates).
const TILES_OFF_ONLY = new Set(["nav.open-teams", "viewer.toggle-pane-full-screen"]);
// An area's ▾ is offered only while its area is registered, which this state doesn't do
// (`registry.area-switcher.test.ts` pins that gate for both areas).
const AREA_GATED = new Set(["viewer.change-bottom-workspace", "viewer.change-right-workspace"]);
// A panel's mode switch, and the right area's full screen, are offered only while that panel is a
// workspace slot, which this state isn't (`panel-behaviour.test.ts` and `global-panes.test.ts`
// pin those gates).
const BOTTOM_SLOT_GATED = new Set([
  "viewer.panel-mode-bottom",
  "viewer.panel-mode-right",
  "viewer.toggle-right-full-screen",
]);
const gated = (a: ShortcutAction) =>
  ITEM_GATED.has(a.id) ||
  TILES_OFF_ONLY.has(a.id) ||
  AREA_GATED.has(a.id) ||
  BOTTOM_SLOT_GATED.has(a.id);

const action = (scope: ShortcutAction["scope"]): ShortcutAction => ({
  id: `test.${scope}`,
  label: scope,
  defaultKeystroke: "CmdOrCtrl+K",
  scope,
  run: () => {},
});

/** The real registry entry for `id` (so a test also pins its scope). */
const registered = (id: string): ShortcutAction => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`no registered action ${id}`);
  return found;
};

/** The keys that act on the focused tile group (its tiles, tabs and layout) and whose run() copes
 *  with no workspace: team-scoped, so a group of files and notes with none open still gets them. */
const TILE_GROUP_KEYS = [
  "viewer.move-tab-left",
  "viewer.move-tab-right",
  "viewer.move-tab-up",
  "viewer.move-tab-down",
  "viewer.move-tile-group-left",
  "viewer.move-tile-group-right",
  "viewer.move-tile-group-up",
  "viewer.move-tile-group-down",
  "viewer.span-tile-group-left",
  "viewer.span-tile-group-right",
  "viewer.span-tile-group-up",
  "viewer.span-tile-group-down",
  "viewer.even-out-tiles",
  "viewer.full-width-tile-left",
  "viewer.full-width-tile-right",
  "viewer.full-height-tile-up",
  "viewer.full-height-tile-down",
  "viewer.close-tile",
  "viewer.undo-tile-layout",
  "viewer.redo-tile-layout",
  "viewer.move-tab-earlier",
  "viewer.move-tab-later",
  "viewer.new-tile-tab",
  "viewer.split-tile-tab-right",
  "viewer.split-tile-tab-down",
  "viewer.move-tile-tab-to",
  "viewer.open-to-the-side",
  "viewer.rename-terminal-tab",
  "viewer.toggle-terminal-zoom",
  "viewer.cycle-terminal-tab-next",
  "viewer.cycle-terminal-tab-prev",
  ...Array.from({ length: 9 }, (_, i) => `viewer.jump-terminal-tab-${i + 1}`),
];

/** Team actions whose target stays on screen around the Settings tab. */
const TEAM_ALLOWED_ON_SETTINGS = [
  ...TILE_GROUP_KEYS,
  "nav.open-workspace",
  "nav.quick-open",
  "nav.show-context",
  "nav.show-agents",
  "nav.show-workspaces",
  "nav.open-note-switcher",
  "nav.focus-left-search",
  "nav.new-in-context",
  "viewer.toggle-terminal",
  "viewer.toggle-nav",
  "viewer.toggle-right-pane",
  "viewer.toggle-right-full-screen",
  "viewer.toggle-pane-full-screen",
  "viewer.show-agents-dock",
  "viewer.toggle-console",
  "viewer.cycle-foreground-layout",
  "weft.jump-to-next-needs-you",
  "viewer.focus-tile-question",
  "viewer.toggle-inbox-rollup",
  "viewer.toggle-agent-inbox",
  ...Array.from({ length: 9 }, (_, i) => `viewer.jump-workspace-${i + 1}`),
  "viewer.flip-last-workspace",
  "viewer.reopen-closed-tab",
  "viewer.send-to-workspace",
  "viewer.new-note",
  "viewer.toggle-file-area",
  "viewer.toggle-file-metadata",
  "viewer.focus-landmark-next",
  "viewer.focus-landmark-prev",
  "story.launch-agent",
];

/** Team actions that act on the active document, which Settings is not. */
const TEAM_BLOCKED_ON_SETTINGS = ["nav.goto-heading", "viewer.edit-file"];

/** Workspace actions whose target is the terminal section, on screen beneath Settings. */
const WORKSPACE_ALLOWED_ON_SETTINGS = [
  "viewer.toggle-source-diff",
  "viewer.toggle-code-editor",
  "viewer.open-group-chat",
  "viewer.cycle-workspace-next",
  "viewer.cycle-workspace-prev",
  "viewer.cycle-epic-next",
  "viewer.cycle-epic-prev",
  "viewer.focus-pane-left",
  "viewer.focus-pane-right",
  "viewer.focus-pane-up",
  "viewer.focus-pane-down",
  "viewer.jump-root-workspace",
  "viewer.close-workspace",
  "viewer.hard-close-workspace",
  "viewer.new-terminal-tab",
  "viewer.new-terminal-on-machine",
  "viewer.split-terminal",
  "viewer.find-in-terminal",
  "viewer.clear-terminal",
];
/** Workspace actions on the active viewer document, which Settings is not: the story key
 *  (⌘⇧U) opens the story there. */
const WORKSPACE_BLOCKED_ON_SETTINGS = ["viewer.export-pdf", "viewer.toggle-story-hud-size"];

const state = (overrides: Partial<DispatchGateState> = {}): DispatchGateState => ({
  settingsPanelOpen: false,
  hasActiveWorkspace: true,
  hasTeam: true,
  rowPopupFocused: false,
  ...overrides,
});

const NO_WORKSPACE = { hasActiveWorkspace: false } as const;

/** The actions that fire in a row popup: global ones that open on top of it, and the CLI toggle. */
const ALLOWED_IN_ROW_POPUP = [
  "settings.open",
  "nav.open-command-palette",
  "nav.open-machines",
  "nav.open-source-repos",
  "nav.open-teams",
  "nav.open-workspaces",
  "viewer.toggle-terminal",
];

describe("isDispatchable", () => {
  describe("with focus in a row popup (the quick view or the inbox chat)", () => {
    const inPopup = () => state({ rowPopupFocused: true });

    it("blocks every registered action but a short list", () => {
      expect([...ROW_POPUP_ALLOWED].sort()).toEqual([...ALLOWED_IN_ROW_POPUP].sort());
      for (const a of SHORTCUT_ACTIONS.filter((a) => !gated(a))) {
        expect(isDispatchable(a, inPopup()), a.id).toBe(ALLOWED_IN_ROW_POPUP.includes(a.id));
        if (ALLOWED_IN_ROW_POPUP.includes(a.id))
          expect(a.scope, a.id).toBe(a.id === "viewer.toggle-terminal" ? "team" : "global");
      }
      // The same actions dispatch again once focus leaves the popup.
      for (const a of SHORTCUT_ACTIONS.filter((a) => !gated(a)))
        expect(isDispatchable(a, state()), a.id).toBe(true);
    });

    it("keeps ⌘I (Toggle Agent Inbox) blocked: the rail it opens is a CLI change", () => {
      expect(isDispatchable(registered("viewer.toggle-agent-inbox"), inPopup())).toBe(false);
      expect(isDispatchable(registered("viewer.toggle-agent-inbox"), state())).toBe(true);
    });

    it("blocks ⌘[ / ⌘] back and forward and ⌘⇧[ / ⌘⇧] tab cycling", () => {
      for (const id of [
        "nav.context-back",
        "nav.context-forward",
        "viewer.cycle-terminal-tab-next",
        "viewer.cycle-terminal-tab-prev",
      ]) {
        expect(isDispatchable(registered(id), inPopup()), id).toBe(false);
        expect(isDispatchable(registered(id), state()), id).toBe(true);
      }
    });

    it("blocks the switcher, which changes the team the tray and workspaces belong to", () => {
      expect(isDispatchable(registered("nav.switch-org"), inPopup())).toBe(false);
      expect(isDispatchable(action("global"), inPopup())).toBe(false);
    });
  });

  describe("the workspace an action needs is the active team's", () => {
    it("every workspace action fires with one focused there, and none without", () => {
      for (const a of SHORTCUT_ACTIONS.filter((x) => x.scope === "workspace")) {
        expect(isDispatchable(a, state()), a.id).toBe(true);
        expect(isDispatchable(a, state({ hasActiveWorkspace: false })), a.id).toBe(false);
      }
    });
  });

  describe("with tile groups on screen and no workspace focused", () => {
    const tilesAlone = () => state({ ...NO_WORKSPACE, tilesOnScreen: true });
    const workspaceKeys = () => SHORTCUT_ACTIONS.filter((x) => x.scope === "workspace");

    it("a workspace key that acts on tiles fires", () => {
      const tileKeys = workspaceKeys().filter((x) => x.tiles);
      expect(tileKeys.map((x) => x.id)).toContain("viewer.focus-pane-left");
      for (const a of tileKeys) {
        expect(isDispatchable(a, tilesAlone()), a.id).toBe(true);
        expect(unavailableHere(a, tilesAlone()), a.id).toBeUndefined();
      }
    });

    it("any other workspace key says it needs a workspace, and runs nothing", () => {
      const others = workspaceKeys().filter((x) => !x.tiles);
      expect(others.map((x) => x.id)).toContain("viewer.cycle-workspace-next");
      for (const a of others) {
        expect(isDispatchable(a, tilesAlone()), a.id).toBe(false);
        expect(unavailableHere(a, tilesAlone()), a.id).toBe(NEEDS_WORKSPACE);
      }
    });

    it("says nothing with no tile on screen either: the key is left alone", () => {
      for (const a of workspaceKeys()) {
        expect(isDispatchable(a, state(NO_WORKSPACE)), a.id).toBe(false);
        expect(unavailableHere(a, state(NO_WORKSPACE)), a.id).toBeUndefined();
      }
    });
  });

  describe("the tile group keys need a team, not a workspace", () => {
    it.each(TILE_GROUP_KEYS)(
      "%s fires with a team and no workspace, and not without a team",
      (id) => {
        expect(isDispatchable(registered(id), state(NO_WORKSPACE))).toBe(true);
        expect(isDispatchable(registered(id), state({ ...NO_WORKSPACE, hasTeam: false }))).toBe(
          false,
        );
      },
    );
  });

  it("always dispatches global actions", () => {
    expect(isDispatchable(action("global"), state())).toBe(true);
    expect(isDispatchable(action("global"), state({ settingsPanelOpen: true }))).toBe(true);
    expect(isDispatchable(action("global"), state({ ...NO_WORKSPACE, hasTeam: false }))).toBe(true);
  });

  describe("workspace scope", () => {
    it("requires a focused workspace", () => {
      expect(isDispatchable(action("workspace"), state({ ...NO_WORKSPACE }))).toBe(false);
    });

    it("is suppressed on the Settings tab unless allowlisted", () => {
      expect(isDispatchable(action("workspace"), state({ settingsPanelOpen: true }))).toBe(false);
    });

    it("classifies every registered workspace action for the Settings tab", () => {
      // A new workspace action fails here until someone files it under allowed or blocked.
      const ids = SHORTCUT_ACTIONS.filter((x) => x.scope === "workspace")
        .map((x) => x.id)
        .sort();
      expect(ids).toEqual(
        [...WORKSPACE_ALLOWED_ON_SETTINGS, ...WORKSPACE_BLOCKED_ON_SETTINGS].sort(),
      );
      expect([...SETTINGS_TAB_WORKSPACE_ALLOWED].sort()).toEqual(
        [...WORKSPACE_ALLOWED_ON_SETTINGS].sort(),
      );
      const onSettings = state({ settingsPanelOpen: true });
      for (const id of WORKSPACE_ALLOWED_ON_SETTINGS) {
        expect(isDispatchable(registered(id), onSettings), id).toBe(true);
        // Still needs a focused workspace.
        expect(
          isDispatchable(registered(id), state({ settingsPanelOpen: true, ...NO_WORKSPACE })),
          id,
        ).toBe(false);
      }
      for (const id of WORKSPACE_BLOCKED_ON_SETTINGS) {
        expect(isDispatchable(registered(id), onSettings), id).toBe(false);
        expect(isDispatchable(registered(id), state()), id).toBe(true);
      }
    });

    it("dispatches when a workspace is focused and Settings is closed", () => {
      expect(isDispatchable(action("workspace"), state())).toBe(true);
    });
  });

  describe("team scope", () => {
    it("requires an open team", () => {
      expect(isDispatchable(action("team"), state({ hasTeam: false }))).toBe(false);
    });

    it("dispatches on the Settings tab: the team view stays on screen around it", () => {
      expect(isDispatchable(action("team"), state({ settingsPanelOpen: true }))).toBe(true);
      const toggle = registered("viewer.toggle-terminal");
      expect(toggle.scope).toBe("team");
      expect(isDispatchable(toggle, state({ settingsPanelOpen: true }))).toBe(true);
    });

    it("still requires an open team on the Settings tab", () => {
      expect(
        isDispatchable(action("team"), state({ settingsPanelOpen: true, hasTeam: false })),
      ).toBe(false);
    });

    it.each(TEAM_BLOCKED_ON_SETTINGS)(
      "keeps the document-only action %s blocked on the Settings tab",
      (id) => {
        const a = registered(id);
        expect(a.scope).toBe("team");
        expect(isDispatchable(a, state({ settingsPanelOpen: true }))).toBe(false);
        expect(isDispatchable(a, state())).toBe(true);
      },
    );

    it("classifies every registered team action for the Settings tab", () => {
      // A new team action fails here until someone files it under allowed or blocked.
      const teamIds = SHORTCUT_ACTIONS.filter((x) => x.scope === "team")
        .map((x) => x.id)
        .sort();
      expect(teamIds).toEqual([...TEAM_ALLOWED_ON_SETTINGS, ...TEAM_BLOCKED_ON_SETTINGS].sort());
      expect([...SETTINGS_TAB_BLOCKED].sort()).toEqual([...TEAM_BLOCKED_ON_SETTINGS].sort());
      for (const id of TEAM_ALLOWED_ON_SETTINGS) {
        if (TILES_OFF_ONLY.has(id) || BOTTOM_SLOT_GATED.has(id)) continue;
        expect(isDispatchable(registered(id), state({ settingsPanelOpen: true })), id).toBe(true);
      }
      for (const id of TEAM_BLOCKED_ON_SETTINGS) {
        expect(isDispatchable(registered(id), state({ settingsPanelOpen: true })), id).toBe(false);
      }
    });

    it("dispatches from the empty roster (open team, no focused workspace)", () => {
      expect(isDispatchable(action("team"), state({ ...NO_WORKSPACE }))).toBe(true);
    });
  });

  describe("an action's capability", () => {
    afterEach(() => {
      resetPlatformCaps();
      vi.restoreAllMocks();
    });
    const exportPdf = () => registered("viewer.export-pdf");

    it("export to PDF needs pdf-export", () => {
      expect(exportPdf().capability).toBe("pdf-export");
    });

    it("refuses the action with the capability off, whatever the state", () => {
      setPlatformCaps({ "pdf-export": "printing isn't built here" });
      expect(isDispatchable(exportPdf(), state())).toBe(false);
    });

    it("dispatches on Linux with it on, and binds its chord", () => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
      setPlatformCaps();
      expect(isDispatchable(exportPdf(), state())).toBe(true);
      expect(resolveBindings({}).get("viewer.export-pdf")?.keystroke).toBe("CmdOrCtrl+Shift+E");
    });

    it("dispatches with it on, and before the capabilities load", () => {
      expect(isDispatchable(exportPdf(), state())).toBe(true);
      setPlatformCaps();
      expect(isDispatchable(exportPdf(), state())).toBe(true);
    });
  });
});

describe("resolveBindings with a capability off", () => {
  afterEach(() => resetPlatformCaps());

  it("binds nothing to the action, so its chord is free for another", () => {
    const chord = "CmdOrCtrl+Shift+E";
    const shortcuts = { "settings.open": chord };
    expect(resolveBindings(shortcuts).get("viewer.export-pdf")?.keystroke).toBe(chord);
    setPlatformCaps({ "pdf-export": "printing isn't built here" });
    const bindings = resolveBindings(shortcuts);
    expect(bindings.get("viewer.export-pdf")).toEqual({ keystroke: "", terminalKeystroke: "" });
    expect(bindings.get("settings.open")?.keystroke).toBe(chord);
    expect([...bindings].filter(([, b]) => b.keystroke === chord).map(([id]) => id)).toEqual([
      "settings.open",
    ]);
  });
});
