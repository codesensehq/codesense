// SPDX-License-Identifier: MIT
/**
 * The tile host's one mount site: with the tiles flag off it mounts nothing, so the team view
 * is today's; with it on it hosts the active team's foreground tree and mounts a viewer only
 * for a tile-ref leaf, once, in its tile's tab frame. A doc or story body keeps the org root it
 * mounted under across team and org switches.
 */
import { act, render } from "@testing-library/react";
import { readFileSync } from "fs";
import { resolve } from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(flag.on) }));

/** Each viewer's file as it mounts and each render, by file. */
const viewers = vi.hoisted(() => ({
  mounts: [] as string[],
  renders: {} as Record<string, number>,
  badges: {} as Record<string, (badge: { count: number; severity: string } | null) => void>,
}));
vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  StoryAwareMarkdown: ({ filePath }: { filePath: string }) => <div data-markdown-of={filePath} />,
}));
vi.mock("@/features/dashboard/components/html-viewer", async () => {
  const { useEffect } = await import("react");
  return {
    HtmlViewer: ({
      filePath,
      visible,
      onBadge,
    }: {
      filePath: string;
      visible: boolean;
      onBadge(badge: { count: number; severity: string } | null): void;
    }) => {
      viewers.renders[filePath] = (viewers.renders[filePath] ?? 0) + 1;
      viewers.badges[filePath] = onBadge;
      useEffect(() => void viewers.mounts.push(filePath), [filePath]);
      return <iframe title={filePath} data-visible={String(visible)} />;
    },
  };
});

// The content kinds' bodies, each a marker: the mount test is about which body a key mounts.
// The story body also counts its renders and shows the org root it was given.
const stories = vi.hoisted(() => ({ renders: 0 }));
vi.mock("@/features/shell/slots/dashboard-tile-body", () => ({
  DashboardTileBody: ({ tileKey }: { tileKey: string }) => <div data-body-of={tileKey} />,
  InboxTileBody: ({ tileKey }: { tileKey: string }) => <div data-body-of={tileKey} />,
}));
vi.mock("@/features/shell/right-pane/builtin-panels", () => ({
  ScratchSlotBody: ({ panelId }: { panelId: string }) => <div data-body-of={panelId} />,
}));
vi.mock("@/features/viewer/components/story-tile-body", () => ({
  StoryTileBody: ({ tileKey, place }: { tileKey: string; place: { orgRoot: string } }) => {
    stories.renders += 1;
    return <div data-body-of={tileKey} data-org-root={place.orgRoot} />;
  },
}));
vi.mock("@/features/viewer/components/diff-tile-body", () => ({
  DiffTileBody: ({ tileKey }: { tileKey: string }) => <div data-body-of={tileKey} />,
  diffNavigatorOf: () => null,
}));
vi.mock("@/features/viewer/components/diff-worktrees", () => ({
  DiffWorktreesProvider: ({ children }: { children: unknown }) => children,
}));

/** Each team's foreground tree, by team key. */
const store = vi.hoisted(() => ({ roots: {} as Record<string, unknown> }));
vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: Object.assign((select: (s: unknown) => unknown) => select({}), {
    getState: () => ({}),
    subscribe: () => () => {},
  }),
  activeForegroundLayout: (_: unknown, teamKey: string) => ({ root: store.roots[teamKey] ?? null }),
}));
const orgs = vi.hoisted(() => ({
  list: [
    { slug: "acme", org_root: "/orgs/acme" },
    { slug: "globex", org_root: "/orgs/globex" },
  ],
}));
vi.mock("@/shared/stores/org-store", () => ({
  useOrgStore: (select: (s: unknown) => unknown) => select({ orgs: orgs.list }),
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { TileHostMount } from "./tile-host-mount";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [leaf("ws-1"), leaf("doc:core/board.html")],
  sizes: [50, 50],
};

const BOARD = "/orgs/acme/core/content/board.html";

async function mount(teamKey: string | null = "acme:core") {
  const view = render(<TileHostMount teamKey={teamKey} />);
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

const frames = (container: HTMLElement) =>
  [...container.querySelectorAll("iframe")].map((frame) => frame.title);
const shownOf = (container: HTMLElement, key: string) =>
  container.querySelector(`[data-tile-body="${key}"]`)?.getAttribute("data-tile-shown");

beforeEach(() => {
  viewers.mounts = [];
  viewers.renders = {};
  viewers.badges = {};
  store.roots = { "acme:core": TREE };
});

describe("the tile host mount", () => {
  it("mounts nothing with the tiles flag off", async () => {
    flag.on = false;
    const { container } = await mount();
    expect(container.innerHTML).toBe("");
    expect(viewers.mounts).toEqual([]);
  });

  it("with the flag on, mounts one viewer for the doc leaf and none for the workspace", async () => {
    flag.on = true;
    const { container } = await mount();
    expect(container.querySelector("[data-tile-host]")).toBeTruthy();
    expect(viewers.mounts).toEqual([BOARD]);
    expect(container.querySelector('[data-tile-body="ws-1"] [data-tile-kind]')).toBeNull();
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
  });

  it("a team switch within the org keeps a doc both trees hold: no remount, no render", async () => {
    flag.on = true;
    store.roots["acme:ops"] = {
      kind: "split",
      axis: "row",
      children: [leaf("doc:core/board.html"), leaf("doc:ops/plan.html")],
      sizes: [50, 50],
    };
    const { container, rerender } = await mount();
    const board = container.querySelector(`iframe[title="${BOARD}"]`);
    viewers.renders = {};
    rerender(<TileHostMount teamKey="acme:ops" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(viewers.mounts).toEqual([BOARD, "/orgs/acme/ops/content/plan.html"]);
    expect(viewers.renders).toEqual({ "/orgs/acme/ops/content/plan.html": 1 });
  });

  it("an org switch keeps each kept doc on the org root it mounted under", async () => {
    flag.on = true;
    // The other org's tree holds the same doc key and one of its own.
    store.roots["globex:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("doc:core/board.html"), leaf("doc:core/plan.html")],
      sizes: [50, 50],
    };
    const { container, rerender } = await mount();
    const board = container.querySelector(`iframe[title="${BOARD}"]`);
    viewers.renders = {};
    rerender(<TileHostMount teamKey="globex:core" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(frames(container)).toEqual([BOARD, "/orgs/globex/core/content/plan.html"]);
    expect(viewers.mounts).toEqual([BOARD, "/orgs/globex/core/content/plan.html"]);
    expect(viewers.renders).toEqual({ "/orgs/globex/core/content/plan.html": 1 });
    // Back again: the doc only the other org shows hides; nothing remounts or re-resolves.
    rerender(<TileHostMount teamKey="acme:core" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(shownOf(container, "doc:core/plan.html")).toBe("false");
    expect(viewers.mounts).toHaveLength(2);
  });

  it("an org root not loaded yet, or no active team, hides kept bodies and unmounts none", async () => {
    flag.on = true;
    store.roots["initech:core"] = TREE;
    const { container, rerender } = await mount();
    const board = container.querySelector(`iframe[title="${BOARD}"]`);
    rerender(<TileHostMount teamKey="initech:core" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(shownOf(container, "doc:core/board.html")).toBe("false");
    rerender(<TileHostMount teamKey={null} />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    rerender(<TileHostMount teamKey="acme:core" />);
    expect(shownOf(container, "doc:core/board.html")).toBe("true");
    expect(viewers.mounts).toEqual([BOARD]);
  });

  it("mounts no viewer for a doc ref the group store would refuse", async () => {
    flag.on = true;
    const refused = [
      "doc:core/../../x.html",
      "doc:../a/b.html",
      "doc:core//x.html",
      "doc:./x.html",
      "doc:core/./x.html",
      "doc:core/a\\b.html",
      "doc:core/~/x.html",
      "doc:core/c:/x.html",
      "doc:Core/x.html",
    ];
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [...refused, "doc:core/ok.html"].map(leaf),
      sizes: refused.map(() => 10).concat(10),
    };
    const { container } = await mount();
    expect(frames(container)).toEqual(["/orgs/acme/core/content/ok.html"]);
  });

  it("puts each tile-ref body under its tab bar, and no bar on a workspace leaf", async () => {
    flag.on = true;
    const { container } = await mount();
    const doc = container.querySelector('[data-tile-body="doc:core/board.html"]');
    expect(
      doc?.querySelector('[role="tablist"] [data-tile-tab="doc:core/board.html"]'),
    ).toBeTruthy();
    expect(doc?.querySelector("[data-tile-tab-name]")?.textContent).toContain("board.html");
    expect(container.querySelector('[data-tile-body="ws-1"] [role="tablist"]')).toBeNull();
  });

  it.each([
    ["dashboard:team:acme:core/board", "dashboard:team:acme:core/board"],
    ["story-page:DEMO-63", "story-page:DEMO-63"],
    ["diff:source:wt-demo-63", "diff:source:wt-demo-63"],
    ["notes:scratch", "tile:notes:scratch"],
    ["inbox:acme", "inbox:acme"],
  ])("mounts the %s body in its frame", async (key, marker) => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf(key)],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const body = container.querySelector(`[data-tile-body="${key}"]`);
    expect(body?.querySelector(`[data-tile-tab="${key}"]`)).toBeTruthy();
    expect(body?.querySelectorAll(`[data-body-of="${marker}"]`)).toHaveLength(1);
  });

  it("an org switch keeps a story body on the org root it mounted under, with no render", async () => {
    flag.on = true;
    const story = "story-page:DEMO-63";
    const tree: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf(story)],
      sizes: [50, 50],
    };
    store.roots = { "acme:core": tree, "globex:core": tree };
    const { container, rerender } = await mount();
    const body = container.querySelector(`[data-body-of="${story}"]`);
    expect(body?.getAttribute("data-org-root")).toBe("/orgs/acme");
    stories.renders = 0;
    rerender(<TileHostMount teamKey="globex:core" />);
    expect(container.querySelector(`[data-body-of="${story}"]`)).toBe(body);
    expect(body?.getAttribute("data-org-root")).toBe("/orgs/acme");
    expect(stories.renders).toBe(0);
  });

  it("puts a markdown doc in its frame, in the markdown viewer on its org's root", async () => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf("doc:core/notes/plan.md")],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const body = container.querySelector('[data-tile-body="doc:core/notes/plan.md"]');
    expect(body?.querySelector('[data-tile-tab="doc:core/notes/plan.md"]')).toBeTruthy();
    expect(
      body?.querySelectorAll('[data-markdown-of="/orgs/acme/core/content/notes/plan.md"]'),
    ).toHaveLength(1);
  });

  it("draws an HTML doc's source in its bar, its team's chip off its team, and its badge", async () => {
    flag.on = true;
    store.roots["acme:ops"] = TREE;
    const { container, rerender } = await mount();
    const doc = () => container.querySelector('[data-tile-body="doc:core/board.html"]');
    expect(doc()?.querySelector("[data-tile-identity]")?.textContent).toBe("core");
    expect(doc()?.querySelector("[data-tile-tab-badge]")).toBeNull();
    act(() => viewers.badges[BOARD]({ count: 3, severity: "info" }));
    expect(doc()?.querySelector("[data-tile-tab-badge]")?.textContent).toBe("3");
    // On another team of the org, the doc's tab names its own team.
    expect(doc()?.querySelector("[data-tile-tab-chip]")).toBeNull();
    rerender(<TileHostMount teamKey="acme:ops" />);
    expect(doc()?.querySelector("[data-tile-tab-chip]")?.textContent).toBe("core");
    expect(viewers.mounts).toEqual([BOARD]);
  });

  it("draws a diff's worktree picker and ‹ › in its bar, and its ⋯", async () => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf("diff:source:wt-demo-63")],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const body = container.querySelector('[data-tile-body="diff:source:wt-demo-63"]');
    expect(body?.querySelector("[data-tile-controls] [data-tile-diff-picker]")).toBeTruthy();
    expect(body?.querySelector('[aria-label="Previous change"]')).toBeTruthy();
    expect(body?.querySelector('[aria-label="Next change"]')).toBeTruthy();
    expect(
      body
        ?.querySelector('[data-tile-tab="diff:source:wt-demo-63"] [role="tab"]')
        ?.getAttribute("aria-haspopup"),
    ).toBe("menu");
  });

  it("is listed among the tiles flag sites", () => {
    const sites = JSON.parse(
      readFileSync(resolve(__dirname, "../../../shared/lib/tiles-flag-sites.json"), "utf8"),
    ) as Array<{ file: string }>;
    expect(sites.map((site) => site.file)).toContain(
      "src/features/shell/components/tile-host-mount.tsx",
    );
  });
});
