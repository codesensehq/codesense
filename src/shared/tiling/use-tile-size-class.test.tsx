// SPDX-License-Identifier: MIT
/**
 * The size hook: a body reads its tile's size class from the provider its host mounts in the
 * body's wrapper. The class comes from the host's rect for that key, never from an observer of
 * its own, and changes only when a threshold is crossed, so a drag inside one class renders
 * nothing in the body. A folded body keeps its class; a body outside a host reads `full`.
 */
import { act, render, screen } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { FULL_SIZE } from "./size-class";
import { TileHost, type TileBodyContext } from "./tile-host";
import { row } from "./tile-host.test-util";
import { TileSizeProvider, useTabBarFit, useTileSizeClass } from "./use-tile-size-class";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);

class FakeObserver {
  static made: FakeObserver[] = [];
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeObserver.made.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  fire() {
    act(() => this.callback([], this as unknown as ResizeObserver));
  }
}

const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
const ROOT = { x: 0, y: 0, width: 1000, height: 800 };

const renders: Record<string, number> = {};
const barRenders: Record<string, number> = {};
function countRender(counts: Record<string, number>, key: string) {
  counts[key] = (counts[key] ?? 0) + 1;
}
function Body({ tileKey }: { tileKey: string }) {
  const size = useTileSizeClass();
  countRender(renders, tileKey);
  return (
    <div data-testid={`body-${tileKey}`} data-xs={String(size.xs)} data-short={String(size.short)}>
      {tileKey}
    </div>
  );
}
function Bar({ tileKey }: { tileKey: string }) {
  const fit = useTabBarFit();
  countRender(barRenders, tileKey);
  return <div data-testid={`bar-${tileKey}`} data-fits={fit.fits} data-folders={fit.folders} />;
}
const renderBody = (key: string, _context: TileBodyContext) => (
  <>
    <Bar tileKey={key} />
    <Body tileKey={key} />
  </>
);

function mount(node: MosaicNode, wrapBody = TileSizeProvider) {
  return render(
    <TileHost node={node} renderBody={renderBody} onSizesCommit={() => {}} wrapBody={wrapBody} />,
  );
}
const resize = (key: string, width: number, height = 800) => {
  boxes.set(key, { x: 0, y: 0, width, height });
  FakeObserver.made[0].fire();
};
const body = (key: string) => screen.getByTestId(`body-${key}`);

beforeEach(() => {
  FakeObserver.made = [];
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const b =
      this.dataset.tileHost !== undefined
        ? ROOT
        : (boxes.get(this.dataset.tileCell ?? "") ?? { x: 0, y: 0, width: 0, height: 0 });
    return { left: b.x, top: b.y, width: b.width, height: b.height } as DOMRect;
  });
  boxes.clear();
  boxes.set("a", { x: 0, y: 0, width: 300, height: 800 });
  boxes.set("b", { x: 300, y: 0, width: 700, height: 800 });
  for (const key of Object.keys(renders)) delete renders[key];
  for (const key of Object.keys(barRenders)) delete barRenders[key];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useTileSizeClass", () => {
  it("reads the class of its own tile's rect", () => {
    mount(row("a", "b"));
    expect(body("a").dataset.xs).toBe("true");
    expect(body("b").dataset.xs).toBe("false");
  });

  it("a drag inside one class renders nothing in the body", () => {
    mount(row("a", "b"));
    for (const key of Object.keys(renders)) delete renders[key];
    resize("a", 260);
    resize("a", 310);
    resize("b", 640);
    expect(renders).toEqual({});
  });

  it("crossing a threshold renders that body once, and no other", () => {
    mount(row("a", "b"));
    for (const key of Object.keys(renders)) delete renders[key];
    resize("a", 320);
    expect(body("a").dataset.xs).toBe("false");
    expect(renders).toEqual({ a: 1 });
    resize("a", 320, 340);
    expect(body("a").dataset.short).toBe("true");
    expect(renders).toEqual({ a: 2 });
  });

  it("growing back keeps the body's DOM node", () => {
    mount(row("a", "b"));
    const node = body("a");
    resize("a", 700, 340);
    resize("a", 300);
    expect(body("a")).toBe(node);
  });

  it("a folded body keeps its class and renders nothing", () => {
    mount(row("a", "b"));
    for (const key of Object.keys(renders)) delete renders[key];
    resize("a", 0, 0);
    expect(body("a").dataset.xs).toBe("true");
    expect(body("a").dataset.short).toBe("false");
    expect(renders).toEqual({});
  });

  it("the bar's fit changes the bar only, and only when what fits changes", () => {
    mount(row("a", "b"));
    expect(screen.getByTestId("bar-a").dataset.fits).toBe("1");
    for (const key of Object.keys(renders)) delete renders[key];
    for (const key of Object.keys(barRenders)) delete barRenders[key];
    resize("a", 260);
    expect(barRenders).toEqual({});
    resize("b", 400);
    expect(screen.getByTestId("bar-b").dataset.fits).toBe("3");
    expect(screen.getByTestId("bar-b").dataset.folders).toBe("false");
    expect(barRenders).toEqual({ b: 1 });
    expect(renders).toEqual({});
  });

  it("outside a host, and with no provider, reads full", () => {
    function Plain() {
      return <span data-testid="plain">{useTileSizeClass() === FULL_SIZE ? "full" : "small"}</span>;
    }
    render(<Plain />);
    expect(screen.getByTestId("plain").textContent).toBe("full");
    const none = ({ children }: { tileKey: string; children: ReactNode }) => <>{children}</>;
    mount(row("a", "b"), none);
    expect(body("a").dataset.xs).toBe("false");
  });
});
