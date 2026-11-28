// SPDX-License-Identifier: MIT
/**
 * The tile host mount with its real content bodies: a built-in dashboard, an Inbox and a story
 * page each keep the team on screen when they first mounted, through a team switch and an org
 * switch, with no remount. Only the frame host, the markdown viewer and the pane listing are
 * stand-ins.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { PaneEntry, PaneListing } from "@/tauri/commands";

import { publishTeamTree } from "../../viewer/lib/team-surface-store";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));

/** Each frame host's props as it renders, and each mount, by panel id. */
const hosts = vi.hoisted(() => ({
  props: {} as Record<string, { teamKey: string }>,
  mounts: [] as string[],
}));
vi.mock("@/features/shell/slots/slot-dashboard-host", async () => {
  const { useEffect } = await import("react");
  return {
    SlotDashboardHost: (p: { panelId: string; teamKey: string }) => {
      hosts.props[p.panelId] = p;
      useEffect(() => void hosts.mounts.push(p.panelId), [p.panelId]);
      return <div data-host-of={p.panelId} />;
    },
  };
});
const pages = vi.hoisted(() => ({
  props: [] as { hostTeamKey: string; teamContentPath: string }[],
}));
vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  StoryAwareMarkdown: (p: { hostTeamKey: string; teamContentPath: string }) => {
    pages.props.push(p);
    return <div data-story-page="" />;
  },
}));
vi.mock("@/shared/lib/pipeline-graph/resolve-story-file-path", () => ({
  storyFilePathFromTree: (tree: { files: Record<string, string> }, id: string) =>
    tree.files[id] ?? null,
}));
const reads = vi.hoisted(() => ({ teams: [] as string[] }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  listPanes: vi.fn(async (org: string, team: string): Promise<PaneListing> => {
    reads.teams.push(`${org}:${team}`);
    return { contentRoot: `/orgs/${org}/${team}`, chain: [team], panes: [builtinBoard(org)] };
  }),
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { TileHostMount } from "./tile-host-mount";

function builtinBoard(org: string): PaneEntry {
  return {
    id: "board",
    title: "Board",
    scope: "private",
    path: `/orgs/${org}/panes/board.html`,
    panesDir: `/orgs/${org}/panes`,
    panelId: `pane:dashboard:built-in:${org}/board`,
    dashboardRef: { scope: "built-in", org, id: "board" },
  };
}

const BOARD = "dashboard:built-in:acme/board";
const STORY = "story-page:DEMO-63";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [leaf(BOARD), leaf("inbox:acme"), leaf(STORY)],
  sizes: [34, 33, 33],
};

beforeEach(() => {
  hosts.props = {};
  hosts.mounts = [];
  pages.props = [];
  reads.teams = [];
  useOrgStore.setState({
    orgs: [
      { slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }, { name: "beta" }] },
      { slug: "globex", org_root: "/orgs/globex", teams: [{ name: "core" }] },
    ] as never,
    lastTeamByOrgSlug: {},
    shownTeamsByOrgSlug: {},
  });
  const layout = { root: TREE } as never;
  useViewerStore.setState({
    foregroundLayout: { "acme:alpha": layout, "acme:beta": layout, "globex:core": layout },
  } as never);
  publishTeamTree("acme:alpha", {
    files: { "DEMO-63": "/orgs/acme/alpha/content/stories/demo.md" },
  } as never);
  publishTeamTree("acme:beta", {
    files: { "DEMO-63": "/orgs/acme/beta/content/stories/demo.md" },
  } as never);
});

async function settle() {
  await act(async () => {
    for (let n = 0; n < 5; n++) await Promise.resolve();
  });
}

describe("the tile host mount's content bodies", () => {
  it("keep the team they first mounted on through a team and an org switch", async () => {
    const view = render(<TileHostMount teamKey="acme:alpha" />);
    await settle();
    expect(hosts.props[`tile:${BOARD}`]?.teamKey).toBe("acme:alpha");
    expect(pages.props.at(-1)).toMatchObject({
      hostTeamKey: "acme:alpha",
      teamContentPath: "/orgs/acme/alpha/content",
    });
    const mounts = [...hosts.mounts];
    const pageRenders = pages.props.length;

    for (const teamKey of ["acme:beta", "globex:core"]) {
      act(() => useOrgStore.setState({ activeTeamName: teamKey.split(":")[1] }));
      view.rerender(<TileHostMount teamKey={teamKey} />);
      await settle();
      expect(hosts.props[`tile:${BOARD}`]?.teamKey, teamKey).toBe("acme:alpha");
      expect(pages.props.length, teamKey).toBe(pageRenders);
    }
    // Nothing remounted, and no body read another team's panes.
    expect(hosts.mounts).toEqual(mounts);
    expect(new Set(reads.teams)).toEqual(new Set(["acme:alpha"]));
  });
});
