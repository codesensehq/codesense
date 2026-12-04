// SPDX-License-Identifier: MIT
/**
 * A tile host draws one scope. By default it is today's one host: the window's main, the `tiles`
 * F6 stop, its bodies in the main row's layer and the window's pins beside its tiles. A second host
 * takes its own stop, its own body layer and no edge, so a window has one main and two stops.
 */
import { act, cleanup, render, screen } from "@/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { fileTileKeyOf } from "@/features/viewer/lib/tile-key-actions";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { focusLandmark } from "@/shared/tiling/landmarks";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  StoryAwareMarkdown: ({ filePath }: { filePath: string }) => <div data-markdown={filePath} />,
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { TileHostMount } from "./tile-host-mount";

const ALPHA = "acme:alpha";
const BETA = "acme:beta";
// Each a markdown file's tile key, read once the org is known.
let PLAN: string;
let NOTES: string;
let TODO: string;
let PINNED: string;

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const split = (...ids: string[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children: ids.map(leaf),
  sizes: ids.map(() => 100 / ids.length),
});

let layer: HTMLElement;
let slot: HTMLElement;

beforeEach(() => {
  useOrgStore.setState({
    orgs: [
      { slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }, { name: "beta" }] },
    ] as never,
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
  });
  PLAN = fileTileKeyOf(ALPHA, "/orgs/acme/alpha/content/plan.md")!;
  NOTES = fileTileKeyOf(ALPHA, "/orgs/acme/alpha/content/notes.md")!;
  TODO = fileTileKeyOf(BETA, "/orgs/acme/beta/content/todo.md")!;
  PINNED = fileTileKeyOf(ALPHA, "/orgs/acme/alpha/content/pinned.md")!;
  useViewerStore.setState({
    foregroundLayout: { [ALPHA]: { root: split(PLAN, NOTES) }, [BETA]: { root: split(TODO) } },
  } as never);
  layer = document.body.appendChild(document.createElement("div"));
  slot = document.body.appendChild(document.createElement("div"));
  useRightBarDock.setState({ layer, slot });
  usePinnedEdge.setState({ pins: [PINNED] });
});

afterEach(() => {
  cleanup();
  usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
  useRightBarDock.setState(useRightBarDock.getInitialState(), true);
  layer.remove();
  slot.remove();
});

async function settle() {
  await act(async () => {});
}

/** The host and its layer as drawn, React's generated ids aside. */
const drawn = (container: HTMLElement) =>
  [container.innerHTML, layer.innerHTML].map((html) => html.replace(/_r_\w+_/g, "_r_"));

const bodyIn = (el: ParentNode, key: string) => el.querySelector(`[data-tile-body="${key}"]`);

it("by default it is the window's main and the tiles stop, drawing in the main row's layer with the window's pins", async () => {
  render(<TileHostMount scope={ALPHA} />);
  await settle();
  const main = screen.getByRole("main");
  expect(main.hasAttribute("data-tile-host-mount")).toBe(true);
  expect(bodyIn(layer, PLAN)).toBeTruthy();
  expect(bodyIn(main, PLAN)).toBeNull();
  expect(bodyIn(layer, PINNED)).toBeTruthy();
  focusLandmark(1);
  expect(document.activeElement).toBe(main);
});

it("draws the same host given a team key by `scope` or by `teamKey`", async () => {
  const byTeamKey = render(<TileHostMount teamKey={ALPHA} />);
  await settle();
  const before = drawn(byTeamKey.container);
  byTeamKey.unmount();
  const byScope = render(<TileHostMount scope={ALPHA} />);
  await settle();
  expect(drawn(byScope.container)).toEqual(before);
});

it("without the edge it draws no pins and no pinned pane, the open pin included", async () => {
  useViewerStore.setState({ rightPaneOpen: true } as never);
  usePinnedEdge.setState({ open: PINNED });
  render(<TileHostMount scope={ALPHA} edge={false} />);
  await settle();
  expect(bodyIn(layer, PLAN)).toBeTruthy();
  expect(bodyIn(document, PINNED)).toBeNull();
  expect(document.querySelector("[data-tile-pane]")).toBeNull();
});

it("two hosts give two F6 stops and one main, the second drawing its bodies in its own layer", async () => {
  render(
    <>
      <TileHostMount scope={ALPHA} />
      <TileHostMount
        scope={BETA}
        landmark="area:second"
        role="region"
        bodyLayer={null}
        edge={false}
      />
    </>,
  );
  await settle();
  const main = screen.getByRole("main");
  expect(screen.getAllByRole("main")).toHaveLength(1);
  const second = document.querySelectorAll<HTMLElement>("[data-tile-host-mount]")[1];
  expect(second.getAttribute("role")).toBe("region");
  expect(second.getAttribute("aria-label")).toBeTruthy();
  expect(bodyIn(second, TODO)).toBeTruthy();
  expect(bodyIn(layer, TODO)).toBeNull();
  expect(bodyIn(layer, PLAN)).toBeTruthy();
  // From outside every stop, F6 enters the first and ⇧F6 the last: the second host's.
  focusLandmark(1);
  expect(document.activeElement).toBe(main);
  (document.activeElement as HTMLElement).blur();
  focusLandmark(-1);
  expect(document.activeElement).toBe(second);
});
