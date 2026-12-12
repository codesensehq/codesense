// SPDX-License-Identifier: MIT
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { TileHost, type TileBodyContext } from "./tile-host";
import { row } from "./tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);

/** Each body draws how many times its tile was reopened, so a test reads it from the DOM. */
const renderBody = (key: string, context: TileBodyContext) => (
  <span data-testid={`opens-${key}`}>{String(context.opens ?? 0)}</span>
);

function Host({ node }: { node: MosaicNode | null }) {
  return <TileHost node={node} renderBody={renderBody} onSizesCommit={() => {}} />;
}

describe("TileBodyContext.opens", () => {
  it("counts a close and reopen of a kept body, and only that tile", () => {
    const view = render(<Host node={row("a", "b")} />);
    const opens = (key: string) => view.getByTestId(`opens-${key}`).textContent;
    expect([opens("a"), opens("b")]).toEqual(["0", "0"]);

    // b is closed: the keep-alive keeps its body mounted, hidden.
    act(() => view.rerender(<Host node={row("a")} />));
    expect(opens("b")).toBe("0");

    // Opened again: the same body, one more open.
    act(() => view.rerender(<Host node={row("a", "b")} />));
    expect([opens("a"), opens("b")]).toEqual(["0", "1"]);

    act(() => view.rerender(<Host node={row("a")} />));
    act(() => view.rerender(<Host node={row("a", "b")} />));
    expect(opens("b")).toBe("2");
  });

  it("does not count a move that keeps the tile open, nor its first mount", () => {
    const view = render(<Host node={row("a", "b")} />);
    act(() => view.rerender(<Host node={row("b", "a")} />));
    const opens = (key: string) => view.getByTestId(`opens-${key}`).textContent;
    expect([opens("a"), opens("b")]).toEqual(["0", "0"]);
    act(() => view.rerender(<Host node={row("b", "a", "c")} />));
    expect(opens("c")).toBe("0");
  });

  it("does not count a swap of the whole tree (a team or org switch) as a reopen", () => {
    const view = render(<Host node={row("a", "b")} />);
    const opens = (key: string) => view.getByTestId(`opens-${key}`).textContent;
    // Every open key goes at once: another tree is on screen, its keys kept mounted, hidden.
    act(() => view.rerender(<Host node={row("x", "y")} />));
    act(() => view.rerender(<Host node={row("a", "b")} />));
    expect([opens("a"), opens("b")]).toEqual(["0", "0"]);
  });
});
