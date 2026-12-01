// SPDX-License-Identifier: MIT
/**
 * The tile host mount under memory pressure: the renderer's pressure event halves the hidden-body
 * cap to 5, so the least recently shown hidden bodies unmount, and its clear returns the cap to 10
 * with nothing remounted. Each doc body sits in its own `Profiler`, so a visible tile that
 * commits on either edge fails. With the tiles flag off no pressure listener is registered.
 */
import { act, render } from "@/test-utils";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => Promise.resolve(flag.on),
}));

/** The pressure subscription: its listener, the state it reads on subscribe, and its subscribes. */
const pressure = vi.hoisted(() => ({
  listener: null as ((over: boolean) => void) | null,
  initial: false,
  subscribes: 0,
  unsubscribes: 0,
}));
vi.mock("@/shared/lib/tauri-listeners", async (original) => ({
  ...(await original<typeof import("@/shared/lib/tauri-listeners")>()),
  subscribeRendererMemoryPressure: (onChange: (over: boolean) => void) => {
    pressure.subscribes += 1;
    pressure.listener = onChange;
    onChange(pressure.initial);
    return () => {
      pressure.unsubscribes += 1;
      pressure.listener = null;
    };
  },
}));

/** Each doc body's commits and mounts, by file: its `Profiler` is the per-tile render seam. */
const docs = vi.hoisted(() => ({
  commits: {} as Record<string, number>,
  mounts: [] as string[],
}));
vi.mock("@/features/dashboard/components/html-viewer", async () => {
  const { useEffect } = await import("react");
  return {
    HtmlViewer: ({ filePath }: { filePath: string }) => {
      useEffect(() => void docs.mounts.push(filePath), [filePath]);
      return (
        <Profiler
          id={filePath}
          onRender={() => (docs.commits[filePath] = (docs.commits[filePath] ?? 0) + 1)}
        >
          <div data-doc={filePath} />
        </Profiler>
      );
    },
  };
});
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { TileHostMount } from "./tile-host-mount";

const docKey = (team: string, n: number) => `doc:acme:${team}/d${n}.html`;
const fileOf = (team: string, n: number) => `/orgs/acme/${team}/content/d${n}.html`;
const treeOf = (keys: string[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children: keys.map((id) => ({ kind: "leaf", id })),
  sizes: keys.map(() => 100 / keys.length),
});

/** Alpha's 8 docs, hidden once beta shows; beta's 2, visible throughout. */
const ALPHA = Array.from({ length: 8 }, (_, n) => docKey("alpha", n));
const BETA = [docKey("beta", 0), docKey("beta", 1)];
const VISIBLE = [fileOf("beta", 0), fileOf("beta", 1)];

beforeEach(() => {
  flag.on = true;
  pressure.listener = null;
  pressure.initial = false;
  pressure.subscribes = 0;
  pressure.unsubscribes = 0;
  docs.commits = {};
  docs.mounts = [];
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }, { name: "beta" }] }],
  } as never);
  useViewerStore.setState({
    foregroundLayout: {
      "acme:alpha": { root: treeOf(ALPHA) },
      "acme:beta": { root: treeOf(BETA) },
    },
  } as never);
});

async function settle() {
  await act(async () => {
    for (let n = 0; n < 5; n++) await Promise.resolve();
  });
}

/** Mounts alpha's 8 docs, then shows beta: 2 visible bodies and alpha's 8 hidden. */
async function withEightHidden() {
  const view = render(<TileHostMount teamKey="acme:alpha" />);
  await settle();
  view.rerender(<TileHostMount teamKey="acme:beta" />);
  await settle();
  return view;
}

const frames = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-doc]")].map((frame) => frame.dataset.doc!);

const visibleCommits = () => VISIBLE.map((file) => docs.commits[file] ?? 0);

const resetCommits = () => {
  docs.commits = {};
};

describe("the tile host mount under memory pressure", () => {
  it("halves the cap to 5 on the pressure event, evicting least recently shown hidden bodies", async () => {
    const { container } = await withEightHidden();
    expect(frames(container)).toHaveLength(10);
    expect(pressure.subscribes).toBe(1);
    resetCommits();

    act(() => pressure.listener!(true));
    await settle();

    // 8 hidden → 5: alpha's 3 least recently shown go; beta's 2 visible stay.
    const shown = frames(container);
    expect(shown).toHaveLength(7);
    expect(shown).not.toContain(fileOf("alpha", 0));
    expect(shown).not.toContain(fileOf("alpha", 1));
    expect(shown).not.toContain(fileOf("alpha", 2));
    expect(shown).toEqual(expect.arrayContaining(VISIBLE));
    expect(visibleCommits()).toEqual([0, 0]);
  });

  it("returns the cap to 10 on the clear event with no remount and no visible commit", async () => {
    const { container } = await withEightHidden();
    act(() => pressure.listener!(true));
    await settle();
    const kept = new Map(
      [...container.querySelectorAll<HTMLElement>("[data-doc]")].map((frame) => [
        frame.dataset.doc,
        frame,
      ]),
    );
    const mounts = [...docs.mounts];
    resetCommits();

    act(() => pressure.listener!(false));
    await settle();

    expect(docs.mounts).toEqual(mounts);
    expect(visibleCommits()).toEqual([0, 0]);
    // Every kept body is the same node: nothing remounted.
    const after = [...container.querySelectorAll<HTMLElement>("[data-doc]")];
    expect(after).toHaveLength(kept.size);
    for (const frame of after) expect(frame).toBe(kept.get(frame.dataset.doc));
  });

  it("mounts an evicted body again only when it is shown again", async () => {
    const view = await withEightHidden();
    act(() => pressure.listener!(true));
    await settle();
    act(() => pressure.listener!(false));
    await settle();
    const before = docs.mounts.length;

    view.rerender(<TileHostMount teamKey="acme:alpha" />);
    await settle();

    // Alpha's 3 evicted docs mount again; its 5 kept ones are the same bodies.
    expect(docs.mounts.slice(before).sort()).toEqual(
      [fileOf("alpha", 0), fileOf("alpha", 1), fileOf("alpha", 2)].sort(),
    );
  });

  it("starts at 5 when the renderer is already under pressure as the host mounts", async () => {
    pressure.initial = true;
    const { container } = await withEightHidden();
    // Beta's 2 visible and only 5 hidden.
    expect(frames(container)).toHaveLength(7);
  });

  it("unsubscribes when the host unmounts", async () => {
    const view = await withEightHidden();
    view.unmount();
    expect(pressure.unsubscribes).toBe(1);
  });

  it("registers no pressure listener with the tiles flag off", async () => {
    flag.on = false;
    const view = render(<TileHostMount teamKey="acme:beta" />);
    await settle();
    expect(view.container.innerHTML).toBe("");
    expect(pressure.subscribes).toBe(0);
  });
});
