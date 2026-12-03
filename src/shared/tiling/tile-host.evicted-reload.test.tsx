// SPDX-License-Identifier: MIT
/**
 * A body the keep-alive evicted that mounts again is reported once, as a reload; a body that
 * stayed mounted, hidden or shown, never is, and a visible body is never evicted.
 */
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { TileHost } from "./tile-host";
import { row } from "./tile-host.test-util";
import { onEvictedReload } from "./tile-keep-alive";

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
afterEach(() => off?.());

describe("an evicted body that mounts again", () => {
  it("is reported once as a reload, and a kept one never is", () => {
    const reloads: string[] = [];
    off = onEvictedReload((key) => reloads.push(key));
    const view = render(<Host node={row("a", "b")} cap={0} />);

    // `b` leaves the tree: hidden past a cap of 0, it is evicted; `a`, shown, stays.
    act(() => view.rerender(<Host node={row("a")} cap={0} />));
    expect(bodies(view.container)).toEqual(["a"]);
    expect(reloads).toEqual([]);

    // Shown again, `b` mounts anew: one reload.
    act(() => view.rerender(<Host node={row("a", "b")} cap={0} />));
    expect(bodies(view.container).sort()).toEqual(["a", "b"]);
    expect(reloads).toEqual(["b"]);

    // Hidden and shown again under a cap that keeps it: no eviction, so no reload.
    act(() => view.rerender(<Host node={row("a")} cap={5} />));
    act(() => view.rerender(<Host node={row("a", "b")} cap={5} />));
    expect(reloads).toEqual(["b"]);
  });
});
