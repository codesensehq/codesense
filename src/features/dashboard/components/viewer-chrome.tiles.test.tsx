// SPDX-License-Identifier: MIT
/**
 * With tiles on, the focused tile owns keyboard scroll and ⌘A: of two file viewers shown in two
 * tiles, only the one in the focused tile's frame scrolls or selects. A viewer in no tile keeps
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
});
