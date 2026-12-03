// SPDX-License-Identifier: MIT
/**
 * A `shell: true` slice draws the workspace or group shell when the tiles flag is on, and the
 * slice's content otherwise. The shell asks for its repo's Home when it shows nothing, says
 * which window holds Home when another does, and draws "Nothing in this window" for an empty
 * group.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";
import { windowFocus } from "@/tauri/commands";

import { SatelliteRoot, type SatelliteContent } from "./satellite-root";
import { SatelliteShell, settleShell, shellTitle } from "./satellite-shell";
import { askHome, resolveLayoutRef } from "./shell-layout";
import type { SliceView } from "./slice";

const store = vi.hoisted(() => ({ empty: false }));

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: vi.fn(async () => true) }));
vi.mock("@/tauri/commands", () => ({
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  windowFocus: vi.fn(async () => {}),
  windowShowMain: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  currentWindowLabel: () => "pane-x",
  closeCurrentWindow: vi.fn(async () => {}),
}));
vi.mock("./shell-layout", () => ({
  askHome: vi.fn(),
  resolveLayoutRef: vi.fn(),
}));
vi.mock("./window-list", () => ({ windowNumberOf: vi.fn(async () => 3) }));
vi.mock("./satellite-tab-item", () => ({
  SatelliteTabItem: () => null,
  useSatelliteTitle: vi.fn(),
}));
vi.mock("./boot-inventory", () => ({ BOOT_EXPORTS: {}, BootRows: () => null, SATELLITE_ROWS: [] }));
vi.mock("./path-listeners", () => ({ useSatellitePathRefresh: () => {} }));
vi.mock("./return-check", () => ({ useReturnCheckListener: () => {} }));
vi.mock("./satellite-shortcuts", () => ({
  useSatelliteShortcutHandler: () => {},
  satelliteGate: () => ({}),
}));
vi.mock("@/features/viewer/hooks/use-workspace-cycle-intercept", () => ({
  useWorkspaceCycleIntercept: () => {},
}));
vi.mock("@/features/viewer/hooks/use-cli-repo-path", () => ({ useCliRepoPath: () => "/repo" }));
vi.mock("@/features/shell/components/title-bar", () => ({ TitleBar: () => <div>title</div> }));
vi.mock("@/features/viewer/components/open-work-strip", () => ({
  OpenWorkStrip: ({ leading }: { leading: React.ReactNode }) => <div>strip {leading}</div>,
}));
vi.mock("@/features/shell/components/tile-host-mount", () => ({
  TileHostMount: () => <div>tiles</div>,
  WorkspaceTileCloseRule: () => null,
}));
vi.mock("@/shared/stores/viewer-store", () => {
  const state = {
    setTrayMode: vi.fn(),
    switchGroup: vi.fn(),
  };
  const useViewerStore = Object.assign((select: (s: typeof state) => unknown) => select(state), {
    getState: () => state,
  });
  return {
    useViewerStore,
    shownGroupsOf: () => GROUPS,
    selectForegroundTileRoot: () => (store.empty ? null : {}),
  };
});

const GROUPS: never[] = [];
const HOME = {
  target: { kind: "foreground" as const, teamKey: "org-a:_none", railKey: null },
  name: "Home",
};

function slice(over: Partial<SliceView> = {}): SliceView {
  return {
    label: "pane-x",
    items: [],
    layoutRef: null,
    pending: false,
    number: 2,
    shell: true,
    repo: "org-a",
    ...over,
  } as SliceView;
}

const sourceOf = (view: SliceView) => ({ current: () => view, subscribe: () => () => {} });

beforeEach(() => {
  store.empty = false;
  useOrgStore.setState({
    orgs: ["org-a", "org-b"].map((slug) => ({ slug, teams: [] }) as unknown as Org),
    activeOrgSlug: "org-a",
    activeTeamName: null,
    stateLoaded: false,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("satellite root", () => {
  it("draws a shell slice through the shell renderer with the flag on", async () => {
    render(
      <SatelliteRoot
        source={sourceOf(slice({ layoutRef: "org-a:fg-1" }))}
        renderer={() => <div>content</div>}
        shellRenderer={() => <div>shell</div>}
      />,
    );
    expect(await screen.findByText("shell")).toBeTruthy();
    expect(screen.queryByText("content")).toBeNull();
  });

  it("hands the layoutRef to the renderer with the flag off", async () => {
    vi.mocked(tilesEnabled).mockResolvedValue(false);
    const seen: SatelliteContent[] = [];
    render(
      <SatelliteRoot
        source={sourceOf(slice({ layoutRef: "org-a:fg-1" }))}
        renderer={(content) => {
          seen.push(content);
          return <div>content</div>;
        }}
        shellRenderer={() => <div>shell</div>}
      />,
    );
    await waitFor(() => expect(tilesEnabled).toHaveBeenCalled());
    expect(screen.getByText("content")).toBeTruthy();
    expect(screen.queryByText("shell")).toBeNull();
    expect(seen.at(-1)).toEqual({ layoutRef: "org-a:fg-1" });
    vi.mocked(tilesEnabled).mockResolvedValue(true);
  });
});

describe("satellite shell", () => {
  it("asks for Home with nothing to show, and names the window holding it", async () => {
    vi.mocked(askHome).mockResolvedValue({ kind: "elsewhere", holder: "pane-y" });
    expect(await settleShell("pane-x", null, "org-a:_none", [])).toEqual({
      kind: "home-elsewhere",
      holder: "pane-y",
      number: 3,
    });
    expect(askHome).toHaveBeenCalledWith("pane-x", "org-a:_none");
  });

  it("asks for Home when its group is gone", async () => {
    vi.mocked(resolveLayoutRef).mockResolvedValue(null);
    vi.mocked(askHome).mockResolvedValue({ kind: "shown" });
    expect(await settleShell("pane-x", "org-a:fg-gone", "org-a:_none", [])).toEqual({
      kind: "resolving",
    });
    expect(askHome).toHaveBeenCalled();
  });

  it("draws Home in window n with Go to window", async () => {
    vi.mocked(askHome).mockResolvedValue({ kind: "elsewhere", holder: "pane-y" });
    render(<SatelliteShell slice={slice()} />);
    expect(await screen.findByText("Home is showing in window 3")).toBeTruthy();
    expect(
      screen.getByText("This window's last item closed, and Home is open elsewhere."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Go to window" }));
    expect(windowFocus).toHaveBeenCalledWith("pane-y");
  });

  it("shows the named target's tiles and its chip, or Nothing in this window when empty", async () => {
    vi.mocked(resolveLayoutRef).mockResolvedValue(HOME);
    render(<SatelliteShell slice={slice({ layoutRef: "org-a:fg-1" })} />);
    expect(await screen.findByText("tiles")).toBeTruthy();
    expect(screen.getByText("window 2")).toBeTruthy();
    expect(document.querySelector('[data-window-role="satellite"]')).toBeTruthy();
    cleanup();

    store.empty = true;
    render(<SatelliteShell slice={slice({ layoutRef: "org-a:fg-1" })} />);
    expect(await screen.findByText("Nothing in this window")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Go to main window" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close window" })).toBeTruthy();
  });

  it("titles the window by what it shows and its repo", () => {
    expect(shellTitle({ kind: "showing", shown: HOME }, "org-a")).toBe("Home · org-a");
    expect(shellTitle({ kind: "resolving" }, "org-a")).toBe("Window");
  });

  it("moves its org to the slice's repo", async () => {
    render(<SatelliteShell slice={slice({ repo: "org-b" })} />);
    await waitFor(() => expect(useOrgStore.getState().activeOrgSlug).toBe("org-b"));
  });
});
