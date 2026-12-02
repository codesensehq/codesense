// SPDX-License-Identifier: MIT
/**
 * With tiles on, the focused tile owns keyboard scroll and ⌘A: of two file viewers shown in two
 * tiles, only the one in the focused tile's frame scrolls (PageDown, the arrows) or selects. A viewer in no tile keeps
 * today's keys.
 */
import { render } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/focus-utils", async (actual) => ({
  ...(await actual<typeof import("@/shared/lib/focus-utils")>()),
  getActivePaneType: () => "file",
}));

import { useViewerScrollKeys } from "./viewer-chrome";

function Viewer({ id }: { id: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  useViewerScrollKeys(scrollRef, proseRef);
  return (
    <div ref={scrollRef} data-testid={`scroll-${id}`}>
      <div ref={proseRef} data-testid={`prose-${id}`}>
        {id} text
      </div>
    </div>
  );
}

function Tile({
  cell,
  focused,
  children,
}: {
  cell: string;
  focused: boolean;
  children: ReactNode;
}) {
  return (
    <div data-tile-frame={cell} data-tile-focused={focused ? "" : undefined}>
      {children}
    </div>
  );
}

const selectAll = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", metaKey: true, ctrlKey: true }));
const selected = () => window.getSelection()?.toString() ?? "";

// happy-dom lays nothing out, so every element reads as shown.
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return document.body;
  },
});

afterEach(() => window.getSelection()?.removeAllRanges());

const press = (key: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key }));

/** Where each viewer's scroll asks to go, by id. */
function scrollsOf(ids: readonly string[]) {
  const asked: Record<string, number[]> = {};
  for (const id of ids) {
    asked[id] = [];
    const el = document.querySelector<HTMLElement>(`[data-testid="scroll-${id}"]`)!;
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 500 });
    el.scrollTo = ((opts: ScrollToOptions) =>
      asked[id].push(opts.top ?? NaN)) as typeof el.scrollTo;
  }
  return asked;
}

describe("keyboard scroll and ⌘A in tiles", () => {
  it("⌘A selects the focused tile's file only", () => {
    render(
      <>
        {/* The unfocused tile's handler runs last, so it would win without the gate. */}
        <Tile cell="b" focused>
          <Viewer id="b" />
        </Tile>
        <Tile cell="a" focused={false}>
          <Viewer id="a" />
        </Tile>
      </>,
    );
    selectAll();
    expect(selected()).toBe("b text");
  });

  it("a viewer in no tile keeps today's ⌘A", () => {
    render(<Viewer id="solo" />);
    selectAll();
    expect(selected()).toBe("solo text");
  });

  it("PageDown and the arrows scroll the focused tile's file only", () => {
    render(
      <>
        <Tile cell="b" focused>
          <Viewer id="b" />
        </Tile>
        <Tile cell="a" focused={false}>
          <Viewer id="a" />
        </Tile>
      </>,
    );
    const asked = scrollsOf(["a", "b"]);
    press("PageDown");
    press("ArrowDown");
    press("ArrowUp");
    // A page is the viewer's height less 80 px; a line is 60 px.
    expect(asked.b).toEqual([420, 60, -60]);
    expect(asked.a).toEqual([]);
  });

  it("the keys follow focus to the other tile", () => {
    const view = render(
      <>
        <Tile cell="b" focused>
          <Viewer id="b" />
        </Tile>
        <Tile cell="a" focused={false}>
          <Viewer id="a" />
        </Tile>
      </>,
    );
    view.rerender(
      <>
        <Tile cell="b" focused={false}>
          <Viewer id="b" />
        </Tile>
        <Tile cell="a" focused>
          <Viewer id="a" />
        </Tile>
      </>,
    );
    const asked = scrollsOf(["a", "b"]);
    press("PageDown");
    press("ArrowDown");
    expect(asked.a).toEqual([420, 60]);
    expect(asked.b).toEqual([]);
  });
});
