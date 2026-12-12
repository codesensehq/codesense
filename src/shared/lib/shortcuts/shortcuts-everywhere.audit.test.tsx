// SPDX-License-Identifier: MIT
/**
 * Every shortcut, from every place focus can be with tiles on. Each registry action's default
 * keystroke is pressed where focus is, the way the window hears it there, and its `run` must fire
 * (or the key must say why it can't act, or a documented exclusion applies):
 * - a terminal's xterm in a tile, a file tile, the Agents and Files nav, a chat input: a `keydown`
 *   on the focused element, through the window's two listeners (the capture-phase terminal catch
 *   and the bubble-phase handler);
 * - a frame-bodied tile (an HTML file, a dashboard, an app): the key its shim forwards
 *   (`dispatchFrameKey`);
 * - a Browser tile's page, a native view: its ⌘⌥ and ⌘⌃ chords come back as a `keydown` on the
 *   document (`replayChord`), its plain ⌘ keys as the native menu's item (`dispatchMenuAction`).
 * Each runs with a workspace focused in the team and with tile groups alone, no workspace in the
 * team's list (the shells run in a workspace only their host holds). Only the layout
 * write, the flag read and the native commands are faked; every `run` is a spy.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
} from "@/test/terminal-layout-harness";
import { restorePlatform, setPlatform } from "@/test/platform";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

const backend = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => backend.tiles),
  windowFocusOwner: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  closedOf: () => [],
  whenPlaced: () => undefined,
}));
const said = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("sonner", async (actual) => ({
  ...(await actual<typeof import("sonner")>()),
  toast: Object.assign(said.toast, { error: said.toast, success: said.toast }),
}));

import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { useShortcutHandler } from "@/shared/hooks/use-shortcut-handler";
import { useWorkspaceCycleIntercept } from "@/features/viewer/hooks/use-workspace-cycle-intercept";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { feedTileFocus } from "@/features/viewer/lib/tile-focus-feed";
import { replayChord } from "@/features/browser/lib/browser-shortcuts";
import { dispatchMenuAction } from "@/app/menu-action-dispatch";
import { dispatchFrameKey } from "@/features/dashboard/components/html-viewer";
import { parseKeystroke } from "./keystroke";
import { SHORTCUT_ACTIONS, type ShortcutAction } from "./registry";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const SHELL = "term-1";
/** The workspace the team's shells run in, as a host holds it: not in the team's list. */
const HOME = "ws:foreman--home";
const PLAN = "doc:acme:default/plan.md";
const BROWSER = "browser:acme:default/1";
const PAGE = "doc:acme:default/board.html";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });

/** Where focus is. `press` delivers the key as the window hears it there. */
type Place = "terminal tile" | "file tile" | "frame tile" | "browser tile" | "nav" | "chat input";
const PLACES: readonly Place[] = [
  "terminal tile",
  "file tile",
  "frame tile",
  "browser tile",
  "nav",
  "chat input",
];

/** The team's state: a workspace focused beside the tile groups, or the groups alone. */
type World = "workspace" | "tiles alone";
const WORLDS: readonly World[] = ["workspace", "tiles alone"];

/**
 * Where an action is not expected to run, and why. Each entry is one decided rule, not a
 * failing key: a key the table finds broken is fixed, not listed here.
 */
const EXCLUDED: ReadonlyArray<{ why: string; skips: (a: ShortcutAction, p: Place) => boolean }> = [
  {
    why: "The right area exists under the right slot only (`available: inRightSlot`).",
    skips: (a) => a.id === "viewer.toggle-right-full-screen",
  },
  {
    why: "Outside a tile and a terminal, ⇧⌘[ and ⇧⌘] are the viewer's own tab cycle.",
    skips: (a, p) =>
      (a.id === "viewer.cycle-terminal-tab-next" || a.id === "viewer.cycle-terminal-tab-prev") &&
      (p === "nav" || p === "chat input"),
  },
];

/**
 * Keys known not to reach their action from a place yet, each waiting on a change outside this
 * table's reach. The table expects each to miss, so the fix fails it and takes its entry out.
 */
const KNOWN_GAPS: ReadonlyArray<{ why: string; id: string; place: Place }> = [
  {
    why: "A page keeps plain ⌘ chords and ⇧⌘I has no menu item with tiles on, so a Browser page's ⇧⌘I reaches nothing.",
    id: "viewer.toggle-inbox-rollup",
    place: "browser tile",
  },
];

/** The tile groups the tree holds, beside the workspace in the `workspace` world. */
function treeOf(world: World): MosaicNode {
  const groups = [leaf(SHELL), leaf(PLAN), leaf(PAGE), leaf(BROWSER)];
  return {
    kind: "split",
    axis: "row",
    sizes: world === "workspace" ? [20, 20, 20, 20, 20] : [25, 25, 25, 25],
    children: world === "workspace" ? [leaf("w1"), ...groups] : groups,
  };
}

/** Draws the window as the workbench does: the CLI's host, the body layer marked with main's
 *  area holding each group's body, the nav, and the right pane's chat. Returns each place's
 *  focus target. */
function draw(): Record<Exclude<Place, "browser tile">, HTMLElement> & {
  browserStage: HTMLElement;
} {
  document.body.replaceChildren();
  document.body.setAttribute("data-tile-host-mount", "");
  const host = document.body.appendChild(document.createElement("div"));
  host.setAttribute("data-xterm-host", "");
  host.setAttribute("data-repo-path", "");
  const layer = document.body.appendChild(document.createElement("section"));
  layer.dataset.tileBodyLayer = "";
  layer.dataset.tileArea = "main";
  const frameOf = (key: string) => {
    const body = layer.appendChild(document.createElement("div"));
    body.dataset.tileBody = key;
    body.dataset.tileShown = "true";
    const frame = body.appendChild(document.createElement("div"));
    frame.dataset.tileFrame = key;
    const tab = frame.appendChild(document.createElement("button"));
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "true");
    return { frame, tab };
  };
  const shell = frameOf(SHELL).frame;
  const session = shell.appendChild(document.createElement("div"));
  session.setAttribute("data-terminal-session-id", "s1");
  const xterm = session.appendChild(document.createElement("div"));
  xterm.className = "xterm";
  const terminal = xterm.appendChild(document.createElement("textarea"));
  const file = frameOf(PLAN).tab;
  // The page's frame: jsdom loads no frame, and the key arrives forwarded either way.
  const page = frameOf(PAGE).frame.appendChild(document.createElement("div"));
  page.tabIndex = -1;
  const browser = frameOf(BROWSER).frame;
  browser.setAttribute("data-browser-tile", BROWSER);
  const browserStage = browser.appendChild(document.createElement("div"));
  browserStage.setAttribute("data-browser-stage", "");
  browserStage.tabIndex = -1;
  const nav = document.body.appendChild(document.createElement("div"));
  nav.setAttribute("data-slot-id", "file-nav");
  const row = nav.appendChild(document.createElement("div"));
  row.setAttribute("role", "treeitem");
  row.tabIndex = 0;
  const pane = document.body.appendChild(document.createElement("aside"));
  const chat = pane.appendChild(document.createElement("textarea"));
  return {
    "terminal tile": terminal,
    "file tile": file,
    "frame tile": page,
    nav: row,
    "chat input": chat,
    browserStage,
  };
}

/** The `keydown` macOS gives a keystroke: ⌘ for CmdOrCtrl, the key's own code. */
function eventInit(keystroke: string): KeyboardEventInit & { key: string } {
  const parts = parseKeystroke(keystroke);
  const key =
    parts.key.length === 1 ? (parts.shift ? parts.key : parts.key.toLowerCase()) : parts.key;
  const code = /^[A-Z]$/.test(parts.key)
    ? `Key${parts.key}`
    : /^[0-9]$/.test(parts.key)
      ? `Digit${parts.key}`
      : (CODES[parts.key] ?? parts.key);
  return {
    key: parts.key === "Space" ? " " : key,
    code,
    metaKey: parts.cmdOrCtrl,
    ctrlKey: !!parts.ctrl,
    altKey: parts.alt,
    shiftKey: parts.shift,
  };
}
const CODES: Record<string, string> = {
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "`": "Backquote",
  "-": "Minus",
  "=": "Equal",
  Space: "Space",
};

/** The actions a key can reach: bound by default, on this OS, acting in this layout. */
function pressable(): ShortcutAction[] {
  return SHORTCUT_ACTIONS.filter(
    (a) => a.defaultKeystroke !== "" && !a.command && !a.unlisted?.() && !a.hidden?.(),
  );
}

let stopFeed: () => void = () => {};
let now = 0;
const runs = new Map<string, ReturnType<typeof vi.fn>>();
const realRuns = new Map<string, () => void>();

beforeAll(() => {
  for (const action of SHORTCUT_ACTIONS) {
    realRuns.set(action.id, action.run);
    const spy = vi.fn();
    runs.set(action.id, spy);
    (action as { run: () => void }).run = spy;
  }
});
afterAll(() => {
  for (const action of SHORTCUT_ACTIONS) {
    (action as { run: () => void }).run = realRuns.get(action.id)!;
  }
});

async function seed(world: World) {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  useViewerStore.setState({
    workspaces: { [TEAM]: world === "workspace" ? [ws("w1")] : [] },
    activeWorkspace: { [TEAM]: world === "workspace" ? "w1" : HOME },
    foregroundLayout: { [TEAM]: { preset: "custom", root: treeOf(world) } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  // The shells' home: a workspace the host runs them in, as tiles, which the team's list doesn't
  // name.
  if (!(world === "workspace"))
    seedTerminalTabs(TEAM, HOME, [
      { session: SHELL, placement: "background", tags: { tile: HOME } },
    ]);
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
}

beforeEach(() => {
  setPlatform("MacIntel");
  vi.spyOn(Date, "now").mockImplementation(() => now);
  stopFeed = feedTileFocus(TEAM);
});
afterEach(() => {
  cleanup();
  stopFeed();
  vi.mocked(Date.now).mockRestore();
  document.body.removeAttribute("data-tile-host-mount");
  document.body.replaceChildren();
  restorePlatform();
});

/** Presses `action`'s key at `place`; whether it ran or said why it can't act. */
function pressAt(action: ShortcutAction, place: Place, targets: ReturnType<typeof draw>): boolean {
  runs.get(action.id)!.mockClear();
  said.toast.mockClear();
  // Each press is its own keystroke: a menu item that follows a frame's key within moments is
  // taken for that key's twin (`isTwinOfLastRun`).
  now += 1000;
  const init = eventInit(action.defaultKeystroke);
  if (place === "browser tile") {
    targets.browserStage.focus();
    // The page's native view: ⌘⌥ and ⌘⌃ come back as a keydown, plain ⌘ keys reach the menu.
    if (init.metaKey && (init.altKey || init.ctrlKey)) replayChord(init as never);
    else if (action.menuPath) dispatchMenuAction(action.id);
  } else if (place === "frame tile") {
    // The page's shim forwards the key; the host matches it with the window's gate.
    targets[place].focus();
    dispatchFrameKey({ ...init, code: init.code ?? "" });
  } else {
    const target = targets[place];
    target.focus();
    target.dispatchEvent(
      new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }),
    );
  }
  return runs.get(action.id)!.mock.calls.length > 0 || said.toast.mock.calls.length > 0;
}

describe.each(WORLDS)("with %s", (world) => {
  it("every shortcut runs from every place focus can be", async () => {
    await seed(world);
    renderHook(() => {
      useShortcutHandler();
      useWorkspaceCycleIntercept("");
    });
    const targets = draw();
    const missed: string[] = [];
    const gapsThatRan: string[] = [];
    for (const action of pressable()) {
      for (const place of PLACES) {
        if (EXCLUDED.some((rule) => rule.skips(action, place))) continue;
        const gap = KNOWN_GAPS.some((g) => g.id === action.id && g.place === place);
        const ran = pressAt(action, place, targets);
        const row = `${place.padEnd(13)} ${action.defaultKeystroke.padEnd(26)} ${action.id}`;
        if (gap && ran) gapsThatRan.push(row);
        else if (!gap && !ran) missed.push(row);
      }
    }
    expect(missed.join("\n")).toBe("");
    expect(gapsThatRan.join("\n")).toBe("");
  });
});
