// SPDX-License-Identifier: MIT
import { act, cleanup, render } from "@testing-library/react";
import { useState, type RefObject } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useColumnFold } from "./use-column-fold";

/** A ResizeObserver that, like the real one, reports each element once when it starts observing.
 *  It stops after a cap, so a loop of observers ends the test instead of hanging it. */
let made = 0;
class ReportingObserver {
  constructor(private readonly cb: ResizeObserverCallback) {
    made++;
  }
  observe() {
    if (made < 50) queueMicrotask(() => this.cb([], this as unknown as ResizeObserver));
  }
  unobserve() {}
  disconnect() {}
}

function Lane({ keys }: { keys: string[] }) {
  // Stable refs, as the tab bar keeps them.
  const [refs] = useState(() => ({
    lane: { current: null } as RefObject<HTMLDivElement | null>,
    list: { current: null } as RefObject<HTMLDivElement | null>,
    fold: { current: null } as RefObject<HTMLDivElement | null>,
  }));
  useColumnFold(keys, keys[0] ?? "", refs, 4);
  return (
    <div ref={refs.lane}>
      <div ref={refs.list}>
        {keys.map((k) => (
          <span key={k}>{k}</span>
        ))}
      </div>
    </div>
  );
}

beforeEach(() => {
  made = 0;
  vi.stubGlobal("ResizeObserver", ReportingObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("observes a lane once, so its first report doesn't start a re-render every frame", async () => {
  render(<Lane keys={["a", "b", "c"]} />);
  for (let i = 0; i < 10; i++) await act(async () => {});
  expect(made).toBe(1);
});
