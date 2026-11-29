// SPDX-License-Identifier: MIT
/**
 * A terminal in a tile past the host's keep-alive cap: the host unmounts its hidden body, the
 * manager parks the display, and the body mounted again takes back the same xterm element. Real
 * xterm displays and a fake terminal server.
 */
import { useEffect } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { TileHost, type TileBodyContext } from "@/shared/tiling/tile-host";
import { bodyCounts, FakeBody, row } from "@/shared/tiling/tile-host.test-util";

import { FakeEventBus, FakeTerminalServer } from "./__test-utils__/fake-terminal-server";
import { createTerminalManager, type TerminalManager } from "./terminal-manager";
import { TerminalSlot } from "./terminal-slot";

const fake = vi.hoisted(() => ({
  bus: null as unknown as import("./__test-utils__/fake-terminal-server").FakeEventBus,
  server: null as unknown as import("./__test-utils__/fake-terminal-server").FakeTerminalServer,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) =>
    fake.bus.listen(name, handler),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock(
  "@/features/viewer/lib/cli-workspace/transport/terminal-session-source",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/features/viewer/lib/cli-workspace/transport/terminal-session-source")
    >()),
    reserveTerminalStream: () => fake.server.reserve(),
    subscribeTerminal: (session: string, stream?: number) => fake.server.subscribe(session, stream),
    unsubscribeTerminal: (stream: number) => fake.server.unsubscribe(stream),
    writePty: vi.fn(async () => {}),
  }),
);
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

const DISPLAY = { fontSizePx: 13 };
const counts = bodyCounts();
let manager: TerminalManager;
const terminal = { mounts: 0, unmounts: 0 };

/** The terminal's tile, counting its mounts; the others are fake bodies. */
function TerminalBody({ context }: { context: TileBodyContext }) {
  useEffect(() => {
    terminal.mounts += 1;
    return () => void (terminal.unmounts += 1);
  }, []);
  return (
    <TerminalSlot sessionId="s1" display={DISPLAY} active={context.visible} manager={manager} />
  );
}

const renderBody = (key: string, context: TileBodyContext) =>
  key === "t" ? (
    <TerminalBody context={context} />
  ) : (
    <FakeBody tileKey={key} context={context} counts={counts} />
  );

const Host = ({ node }: { node: MosaicNode }) => (
  <TileHost node={node} renderBody={renderBody} onSizesCommit={() => {}} keepAliveCap={1} />
);

beforeEach(() => {
  counts.reset();
  terminal.mounts = 0;
  terminal.unmounts = 0;
  fake.bus = new FakeEventBus();
  fake.server = new FakeTerminalServer(fake.bus);
  fake.server.open("s1");
  manager = createTerminalManager({
    createWebgl: () => {
      throw new Error("no WebGL in tests");
    },
  });
});

afterEach(() => {
  manager.dispose("s1");
});

describe("a terminal tile past the keep-alive cap", () => {
  it("is unmounted while hidden and takes back the same xterm element when shown", async () => {
    const view = render(<Host node={row("t", "b", "c")} />);
    await act(async () => {
      await vi.waitFor(() => expect(manager.terminal("s1")?.element).toBeTruthy());
    });
    const display = manager.terminal("s1")!.element!;
    expect(view.container.querySelectorAll(".xterm")).toHaveLength(1);

    // Hide it, then another: with a cap of 1 the terminal, hidden first, is evicted.
    act(() => view.rerender(<Host node={row("b", "c")} />));
    act(() => view.rerender(<Host node={row("c")} />));
    expect(terminal.unmounts).toBe(1);
    expect(view.container.querySelector(".xterm")).toBeNull();
    expect(view.container.contains(display)).toBe(false);

    // Shown again: the body remounts, and the display is the same element.
    act(() => view.rerender(<Host node={row("c", "t")} />));
    await act(async () => {
      await vi.waitFor(() => expect(view.container.contains(display)).toBe(true));
    });
    expect(terminal.mounts).toBe(2);
    expect(view.container.querySelectorAll(".xterm")).toHaveLength(1);
    expect(manager.terminal("s1")!.element).toBe(display);
  });
});
