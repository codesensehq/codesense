// SPDX-License-Identifier: MIT
/**
 * A body the keep-alive evicted that mounts again is reported once, as a reload; a body that
 * stayed mounted, hidden or shown, never is, and a visible body is never evicted.
 */
import { act, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { TileHost } from "./tile-host";
import { leaf, row } from "./tile-host.test-util";
import { forgetClosedEvicted, onEvictedReload, useEvictedKeys } from "./tile-keep-alive";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);

const renderBody = (key: string) => <div data-body={key} />;

function Host({ node, cap }: { node: MosaicNode; cap?: number }) {
  return (
    <TileHost node={node} renderBody={renderBody} onSizesCommit={() => {}} keepAliveCap={cap} />
  );
}

const bodies = (root: HTMLElement) =>
  [...root.querySelectorAll("[data-body]")].map((el) => el.getAttribute("data-body"));

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  forgetClosedEvicted(() => false);
});

/** The evicted keys, as a tab bar reads them. */
let unloaded: ReadonlySet<string> = new Set();
function Watch() {
  const keys = useEvictedKeys();
  useLayoutEffect(() => {
    unloaded = keys;
  }, [keys]);
  return null;
}

describe("an evicted body that mounts again", () => {
  it("is not a reload once its tile closed, and a kept one never is", () => {
    const reloads: string[] = [];
    off = onEvictedReload((key) => reloads.push(key));
    render(<Watch />);
    const view = render(<Host node={row("a", "b")} cap={0} />);

    // `b`'s tile closes: hidden past a cap of 0, it is evicted; `a`, shown, stays.
    act(() => view.rerender(<Host node={row("a")} cap={0} />));
    expect(bodies(view.container)).toEqual(["a"]);
    expect(reloads).toEqual([]);
    // `b` is no longer in any cell, so it is forgotten, not kept as unloaded.
    expect([...unloaded]).toEqual([]);

    // Opened again, `b` mounts fresh: an open, not a reload.
    act(() => view.rerender(<Host node={row("a", "b")} cap={0} />));
    expect(bodies(view.container).sort()).toEqual(["a", "b"]);
    expect(reloads).toEqual([]);

    // Hidden and shown again under a cap that keeps it: no eviction, so no reload.
    act(() => view.rerender(<Host node={row("a")} cap={5} />));
    act(() => view.rerender(<Host node={row("a", "b")} cap={5} />));
    expect(reloads).toEqual([]);
  });

  it("shows a hidden tab of a cell as unloaded until it shows again", () => {
    const reloads: string[] = [];
    off = onEvictedReload((key) => reloads.push(key));
    render(<Watch />);
    // One tile, `a`, with two tabs.
    const Tabs = ({ active }: { active: string }) => (
      <TileHost
        node={leaf("a")}
        renderBody={renderBody}
        onSizesCommit={() => {}}
        cellTabs={new Map([["a", { active, keys: ["a", "b"] }]])}
        keepAliveCap={0}
      />
    );
    const view = render(<Tabs active="a" />);

    // `b` picked: `a` is hidden past a cap of 0 and evicted, still a tab, so it shows unloaded.
    act(() => view.rerender(<Tabs active="b" />));
    expect(bodies(view.container)).toEqual(["b"]);
    expect([...unloaded]).toEqual(["a"]);

    // `a` picked again: it mounts anew and says so, and is no longer unloaded.
    act(() => view.rerender(<Tabs active="a" />));
    expect(reloads).toEqual(["a"]);
    expect([...unloaded]).toEqual(["b"]);
  });
});
