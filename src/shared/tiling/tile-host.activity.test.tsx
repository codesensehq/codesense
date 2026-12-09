// SPDX-License-Identifier: MIT
import { act, fireEvent, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { TileActivity, TileHost, useTileShown, type TileBodyContext } from "./tile-host";
import { row } from "./tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);

/** Each body's poll ticks. */
const ticks: Record<string, number> = {};

/** A body with a poller: one tick per second, and one read as it starts, as a refresh. */
function Poller({ tileKey }: { tileKey: string }) {
  useEffect(() => {
    ticks[tileKey] = (ticks[tileKey] ?? 0) + 1;
    const id = setInterval(() => (ticks[tileKey] = (ticks[tileKey] ?? 0) + 1), 1_000);
    return () => clearInterval(id);
  }, [tileKey]);
  return <div data-testid={`poller-${tileKey}`} />;
}

/** Draws its body's answer, so a test reads it from the DOM. */
function Probe({ tileKey }: { tileKey: string }) {
  return <span data-testid={`shown-${tileKey}`}>{String(useTileShown())}</span>;
}

const renderBody = (key: string, _context: TileBodyContext) => (
  <>
    <Probe tileKey={key} />
    <TileActivity>
      <Poller tileKey={key} />
    </TileActivity>
  </>
);

function Host({ node }: { node: MosaicNode | null }) {
  return <TileHost node={node} renderBody={renderBody} onSizesCommit={() => {}} />;
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const k of Object.keys(ticks)) delete ticks[k];
});
afterEach(() => vi.useRealTimers());

describe("useTileShown", () => {
  it("is true outside a tile body", () => {
    const view = render(<Probe tileKey="outside" />);
    expect(view.getByTestId("shown-outside").textContent).toBe("true");
  });

  it("follows the body's shown state: true in the tree, false once kept but hidden", () => {
    const view = render(<Host node={row("a", "b")} />);
    const shown = (key: string) => view.getByTestId(`shown-${key}`).textContent;
    expect([shown("a"), shown("b")]).toEqual(["true", "true"]);
    act(() => view.rerender(<Host node={row("a")} />));
    expect([shown("a"), shown("b")]).toEqual(["true", "false"]);
  });
});

describe("TileActivity", () => {
  it("pauses a hidden body's poller and resumes it, with a fresh read, on show", () => {
    const view = render(<Host node={row("a", "b")} />);
    act(() => vi.advanceTimersByTime(3_000));
    expect(ticks.b).toBe(4);

    // Hidden: kept mounted (its DOM stays), but its poller stops.
    act(() => view.rerender(<Host node={row("a")} />));
    const hiddenAt = ticks.b;
    const aAt = ticks.a;
    act(() => vi.advanceTimersByTime(10_000));
    expect(ticks.b).toBe(hiddenAt);
    expect(ticks.a).toBe(aAt + 10);
    expect(view.getByTestId("poller-b", { exact: true })).toBeTruthy();

    // Shown again: it reads at once, then polls on.
    act(() => view.rerender(<Host node={row("a", "b")} />));
    expect(ticks.b).toBe(hiddenAt + 1);
    act(() => vi.advanceTimersByTime(2_000));
    expect(ticks.b).toBe(hiddenAt + 3);
  });

  it("keeps a hidden body's state across hide and show", () => {
    function Counter() {
      const [n, setN] = useState(0);
      return (
        <button type="button" data-testid="count" onClick={() => setN((v) => v + 1)}>
          {n}
        </button>
      );
    }
    const body = (key: string) =>
      key === "b" ? (
        <TileActivity>
          <Counter />
        </TileActivity>
      ) : null;
    const view = render(
      <TileHost node={row("a", "b")} renderBody={body} onSizesCommit={() => {}} />,
    );
    fireEvent.click(view.getByTestId("count"));
    fireEvent.click(view.getByTestId("count"));
    act(() =>
      view.rerender(<TileHost node={row("a")} renderBody={body} onSizesCommit={() => {}} />),
    );
    act(() =>
      view.rerender(<TileHost node={row("a", "b")} renderBody={body} onSizesCommit={() => {}} />),
    );
    expect(view.getByTestId("count").textContent).toBe("2");
  });
});
