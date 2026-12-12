// SPDX-License-Identifier: MIT
/**
 * The quick view: one sheet for looking at a thing before opening it. A peek shows it, the same
 * peek again closes it, another replaces it; Open puts it in a tile and closes, unless every
 * group is full; Esc and a press outside close it.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

const calls = vi.hoisted(() => ({
  open: vi.fn((..._: unknown[]) => true),
  live: vi.fn((..._: unknown[]): string | null => "acme:core"),
  cell: vi.fn((..._: unknown[]): string | null => null),
  body: vi.fn(),
  openKey: vi.fn((..._: unknown[]) => true),
  openChange: vi.fn((..._: unknown[]) => true),
}));
vi.mock("../lib/open-target-in-tiles", () => ({ openTargetInTiles: calls.open }));
vi.mock("../lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("../lib/tile-key-actions")>()),
  liveCopyOf: calls.live,
  onScreenCellHolding: calls.cell,
  openKeyInTiles: calls.openKey,
  openChangeInTiles: calls.openChange,
}));
vi.mock("@/features/git-sync/components/markdown-redline-viewer", () => ({
  MarkdownRedlineViewer: ({ absPath, navRepoPath }: { absPath: string; navRepoPath: string }) => (
    <div data-testid="quick-view-changes">{`${absPath} @ ${navRepoPath}`}</div>
  ),
}));
vi.mock("@/features/shell/components/tile-body-kinds", () => ({
  tileBodyKinds: [
    {
      matches: (key: string) => key.startsWith("page:"),
      Body: ({ tileKey }: { tileKey: string }) => <div data-testid="tile-body">{tileKey}</div>,
    },
  ],
}));
vi.mock("@/shared/lib/render-viewer", () => ({
  renderViewer: (common: { filePath: string }, md: unknown) => {
    calls.body(common, md);
    return <div data-testid="quick-view-body">{common.filePath}</div>;
  },
}));

import {
  QUICK_VIEW_TRIGGER_ATTR,
  canPeekTileKey,
  closeQuickView,
  openQuickView,
  peek,
  peekFile,
  peekTeamFile,
  peekTeamChange,
  followPeek,
  quickViewTarget,
} from "../lib/quick-view-store";
import { PeekedTileOutline, QuickView } from "./quick-view";

const org: Org = {
  slug: "acme",
  display_name: "Acme",
  created_at: "",
  remote_url: null,
  config_flags: {},
  people: [],
  org_root: "/orgs/acme",
  teams: [{ name: "core", source_repos: [] }],
};
const root = "/orgs/acme/core/content";
const plan = { org: "acme", team: "core", path: `${root}/research/plan.md` };
const notes = { org: "acme", team: "core", path: `${root}/notes.md` };

beforeEach(() => {
  calls.open.mockReset().mockReturnValue(true);
  calls.live.mockReset().mockReturnValue("acme:core");
  calls.body.mockReset();
  calls.openKey.mockReset().mockReturnValue(true);
  calls.openChange.mockReset().mockReturnValue(true);
  useOrgStore.setState({ orgs: [org], activeOrgSlug: "acme", activeTeamName: "core" });
  act(() => closeQuickView());
});

describe("peek", () => {
  it("shows a file, and the same file again closes it", () => {
    peekFile(plan);
    expect(quickViewTarget()).toEqual({ kind: "file", ...plan });
    peekFile(plan);
    expect(quickViewTarget()).toBeNull();
  });

  it("replaces what it shows with another file, never stacking", () => {
    peekFile(plan);
    peekFile(notes);
    expect(quickViewTarget()).toEqual({ kind: "file", ...notes });
  });

  it("treats the same file at another anchor as the same thing", () => {
    peekFile(plan);
    peekFile({ ...plan, hash: "#goals" });
    expect(quickViewTarget()).toBeNull();
  });
});

describe("a nav file", () => {
  it("peeks at a path in a team's tiles, and at nothing for a key with no team", () => {
    expect(peekTeamFile("acme:core", plan.path)).toBe(true);
    expect(quickViewTarget()).toEqual({ kind: "file", ...plan });
    closeQuickView();
    expect(peekTeamFile("acme", plan.path)).toBe(false);
    expect(quickViewTarget()).toBeNull();
  });
});

describe("following the selection", () => {
  it("moves a shown file peek to the selected file, and peeks nothing when none is shown", () => {
    followPeek("acme:core", notes.path);
    expect(quickViewTarget()).toBeNull();
    peekFile(plan);
    followPeek("acme:core", notes.path);
    expect(quickViewTarget()).toEqual({ kind: "file", ...notes });
    followPeek("acme:core", notes.path);
    expect(quickViewTarget()).toEqual({ kind: "file", ...notes });
  });
});

describe("Open", () => {
  it("opens it as a kept tile, focused where it is, and closes", () => {
    peekFile({ ...plan, hash: "#goals" });
    expect(openQuickView()).toBe(true);
    expect(calls.open).toHaveBeenCalledWith(plan, { preview: false, hash: "#goals" });
    expect(quickViewTarget()).toBeNull();
  });

  it("stays open when every group is full, so nothing opened", () => {
    calls.live.mockReturnValue(null);
    render(<QuickView />);
    act(() => peekFile(plan));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(quickViewTarget()).toEqual({ kind: "file", ...plan });
    expect(screen.getByRole("alert").textContent).toMatch(/Every group is full/);
  });
});

describe("the sheet", () => {
  it("names the file and its path in its team, as a preview, its body the file's viewer", () => {
    calls.live.mockReturnValue(null);
    render(<QuickView />);
    act(() => peekFile(plan));
    const dialog = screen.getByRole("dialog", { name: "Quick view of plan.md" });
    expect(dialog.textContent).toContain("plan.md");
    expect(dialog.textContent).toContain("research/plan.md");
    expect(dialog.textContent).toContain("Preview");
    expect(screen.getByRole("button", { name: "Open" })).toBeTruthy();
    expect(screen.getByTestId("quick-view-body").textContent).toBe(plan.path);
    expect(calls.body).toHaveBeenCalledWith(
      { filePath: plan.path, hostTeamKey: "acme:core", teamContentPath: root },
      {},
    );
  });

  it("offers Go to tile when a tile already holds the file", () => {
    render(<QuickView />);
    act(() => peekFile(plan));
    fireEvent.click(screen.getByRole("button", { name: "Go to tile" }));
    expect(calls.open).toHaveBeenCalledWith(plan, { preview: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes to it on ⌘↵ too, keeping ⌥↵ for picking a group", () => {
    render(<QuickView />);
    act(() => peekFile(plan));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter", altKey: true });
    expect(calls.open).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter", metaKey: true });
    expect(calls.open).toHaveBeenCalledWith(plan, { preview: false });
  });

  it("closes on Esc and on its Close button", () => {
    render(<QuickView />);
    act(() => peekFile(plan));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => peekFile(plan));
    fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens on ↵ on the sheet", () => {
    render(<QuickView />);
    act(() => peekFile(plan));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(calls.open).toHaveBeenCalledWith(plan, { preview: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on a press outside, but a peek trigger decides for itself", () => {
    render(
      <>
        <button type="button">elsewhere</button>
        <button type="button" {...{ [QUICK_VIEW_TRIGGER_ATTR]: "" }}>
          chip
        </button>
        <QuickView />
      </>,
    );
    act(() => peekFile(plan));
    fireEvent.pointerDown(screen.getByRole("button", { name: "chip" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: "elsewhere" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a built-in", () => {
  const settings = { kind: "tile" as const, key: "page:settings", label: "Settings" };

  it("shows as its tile draws it, named as a built-in", () => {
    calls.live.mockReturnValue(null);
    render(<QuickView />);
    act(() => peek(settings));
    const dialog = screen.getByRole("dialog", { name: "Quick view of Settings" });
    expect(dialog.textContent).toContain("Built-in");
    expect(screen.getByTestId("tile-body").textContent).toBe("page:settings");
  });

  it("opens its key in the tiles on screen, and the same peek again closes it", () => {
    peek(settings);
    expect(openQuickView()).toBe(true);
    expect(calls.openKey).toHaveBeenCalledWith("acme:core", "page:settings");
    expect(quickViewTarget()).toBeNull();
    peek(settings);
    peek(settings);
    expect(quickViewTarget()).toBeNull();
  });

  it("peeks pages and the Inbox, never a browser, a note or an agent", () => {
    expect(canPeekTileKey("page:settings")).toBe(true);
    expect(canPeekTileKey("inbox:acme")).toBe(true);
    expect(canPeekTileKey("browser:abc123")).toBe(false);
    expect(canPeekTileKey("notes:scratch")).toBe(false);
  });
});

describe("the peeked tile's outline", () => {
  it("outlines the group already holding the peeked file, and nothing for one no tile holds", () => {
    const group = document.createElement("div");
    group.setAttribute("data-tile-cell", "t1");
    group.getBoundingClientRect = () =>
      ({ left: 300, top: 40, width: 500, height: 400 }) as DOMRect;
    document.body.append(group);
    calls.cell.mockImplementation((_scope, key) => (String(key).includes("plan.md") ? "t1" : null));
    render(<PeekedTileOutline />);
    const outline = screen.getByTestId("peeked-tile-outline");
    act(() => peekFile(plan));
    expect(outline.style.opacity).toBe("1");
    expect(outline.style.left).toBe("300px");
    expect(outline.style.width).toBe("500px");
    act(() => peekFile(notes));
    expect(outline.style.opacity).toBe("0");
    group.remove();
  });
});

describe("an agent", () => {
  const agent = { kind: "agent" as const, teamKey: "acme:core", handle: "kit" };

  it("is the one thing shown: a file peek replaces it, and its second peek closes it", () => {
    peek(agent);
    expect(quickViewTarget()).toEqual(agent);
    peekFile(plan);
    expect(quickViewTarget()).toEqual({ kind: "file", ...plan });
    peek(agent);
    peek(agent);
    expect(quickViewTarget()).toBeNull();
  });

  it("has its frame drawn by the Agents list, not here, and opens there", () => {
    render(<QuickView />);
    act(() => peek(agent));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openQuickView()).toBe(false);
    expect(calls.open).not.toHaveBeenCalled();
  });
  });
});

describe("a changed file from the nav's Changes", () => {
  const repo = "/orgs/acme";

  it("shows its Changes first, and its Changes | File control switches to the file", () => {
    calls.live.mockReturnValue(null);
    render(<QuickView />);
    act(() => void peekTeamChange("acme:core", plan.path, repo));
    expect(screen.getByTestId("quick-view-changes").textContent).toBe(`${plan.path} @ ${repo}`);
    fireEvent.click(screen.getByRole("radio", { name: "File" }));
    expect(screen.queryByTestId("quick-view-changes")).toBeNull();
    expect(screen.getByTestId("quick-view-body").textContent).toBe(plan.path);
  });

  it("opens its tile on its Changes, or on the file once switched", () => {
    calls.live.mockReturnValue(null);
    act(() => void peekTeamChange("acme:core", plan.path, repo));
    openQuickView();
    expect(calls.openChange).toHaveBeenCalledWith("acme:core", repo, plan.path, { preview: false });
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("keeps showing Changes as the selection moves", () => {
    act(() => void peekTeamChange("acme:core", plan.path, repo));
    followPeek("acme:core", notes.path);
    expect(quickViewTarget()).toMatchObject({ path: notes.path, changes: repo, mode: "changes" });
  });
});
