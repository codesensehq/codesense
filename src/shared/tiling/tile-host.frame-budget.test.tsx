// SPDX-License-Identifier: MIT
/**
 * One frame budget for both views: a hidden body the host keeps alive keeps its frame in
 * `BridgedFrameBudget`, marked not visible, and only an eviction takes it out.
 */
import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useFrameRecord } from "@/features/dashboard/components/use-frame-record";
import { mintFrame } from "@/tauri/commands";

import { frameFixture } from "../../../tests/support/fixtures/frame";
import type { MosaicNode } from "./mosaic-tree";
import { TileHost, type TileBodyContext } from "./tile-host";
import { row } from "./tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);
vi.mock("@/tauri/commands", () => ({ mintFrame: vi.fn(), releaseFrame: vi.fn(async () => {}) }));

/** The app's one budget, as the frame hook builds it, with the visibility it was last told. */
const spy = vi.hoisted(() => ({
  budget: null as { size: number } | null,
  visible: new Map<string | symbol, boolean>(),
}));
vi.mock("@/features/dashboard/lib/bridged-frame-budget", async (original) => {
  const real = await original<typeof import("@/features/dashboard/lib/bridged-frame-budget")>();
  type Budget = InstanceType<typeof real.BridgedFrameBudget>;
  class RecordedBudget extends real.BridgedFrameBudget {
    constructor(...args: ConstructorParameters<typeof real.BridgedFrameBudget>) {
      super(...args);
      spy.budget = this;
    }
    override register(...args: Parameters<Budget["register"]>) {
      spy.visible.set(args[0], args[1].visible);
      return super.register(...args);
    }
    override update(...args: Parameters<Budget["update"]>) {
      if (args[1].visible !== undefined) spy.visible.set(args[0], args[1].visible);
      super.update(...args);
    }
  }
  return { BridgedFrameBudget: RecordedBudget };
});

/** A doc body with a real bridged frame. */
function FrameBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const { frameRecord } = useFrameRecord(
    9123,
    { documentPath: `/ctx/${tileKey}.html`, contentRoot: "/ctx", slot: "centre" },
    { visible: context.visible, unsaved: false },
  );
  return frameRecord ? <div data-frame={frameRecord.frameId} /> : null;
}
const renderBody = (key: string, context: TileBodyContext) => (
  <FrameBody tileKey={key} context={context} />
);

function Host({ node, cap }: { node: MosaicNode; cap?: number }) {
  return (
    <TileHost node={node} renderBody={renderBody} onSizesCommit={() => {}} keepAliveCap={cap} />
  );
}

const visibility = () => [...spy.visible.values()].sort();

beforeEach(() => {
  spy.visible.clear();
  vi.mocked(mintFrame).mockImplementation(async (args) => ({
    ...frameFixture(args),
    frameId: args.documentPath,
  }));
});

describe("the tile host and the frame budget", () => {
  it("a hidden body's frame still counts against BridgedFrameBudget until it is evicted", async () => {
    const view = render(<Host node={row("a", "b")} />);
    await waitFor(() => expect(view.container.querySelectorAll("[data-frame]")).toHaveLength(2));
    expect(spy.budget?.size).toBe(2);
    expect(visibility()).toEqual([true, true]);

    // `b` leaves the tree and stays mounted hidden: its frame is still one of the budget's.
    act(() => view.rerender(<Host node={row("a")} />));
    expect(view.container.querySelectorAll("[data-frame]")).toHaveLength(2);
    expect(spy.budget?.size).toBe(2);
    expect(visibility()).toEqual([false, true]);

    // The keep-alive lets it go: only then does the budget drop its frame.
    act(() => view.rerender(<Host node={row("a")} cap={0} />));
    expect(view.container.querySelectorAll("[data-frame]")).toHaveLength(1);
    expect(spy.budget?.size).toBe(1);
  });
});
