// SPDX-License-Identifier: MIT
/**
 * Seam test: the quick view and the CLI's tiles show one session live through the real terminal
 * manager and real `TerminalSlot`s. Only the terminal server is faked. A shown tile keeps its
 * display and the popup mirrors it (both live); a terminal the CLI does not show, including every
 * terminal while the CLI column is hidden, the popup borrows and gives back.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QuickSendPopover } from "@/features/viewer/components/agents-quick-send";
import {
  FakeEventBus,
  FakeTerminalServer,
} from "@/shared/terminal/__test-utils__/fake-terminal-server";
import { createTerminalManager, type TerminalManager } from "@/shared/terminal/terminal-manager";
import { TerminalSlot } from "@/shared/terminal/terminal-slot";

const fake = vi.hoisted(() => ({
  bus: null as unknown as import("@/shared/terminal/__test-utils__/fake-terminal-server").FakeEventBus,
  server:
    null as unknown as import("@/shared/terminal/__test-utils__/fake-terminal-server").FakeTerminalServer,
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

const DISPLAY = { fontSizePx: 13 };
let manager: TerminalManager;

beforeEach(() => {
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
  // The popup is portalled into the body: unmount it before clearing the body.
  cleanup();
  manager.dispose("s1");
  document.body.innerHTML = "";
});

/** A CLI tile showing session s1, shown or hidden (the CLI column, or another tab in front). */
function Tile({ shown }: { shown: boolean }) {
  return (
    <TerminalSlot
      data-testid="tile"
      sessionId="s1"
      display={DISPLAY}
      active={shown}
      focusOnReveal
      manager={manager}
    />
  );
}

/** The row the popup opened from, made once for every render. */
const ROW = document.createElement("button");

function Popup({ open }: { open: boolean }) {
  return open ? (
    <QuickSendPopover
      agent={{ kind: "agent", teamKey: "acme:backend", handle: "worker" }}
      anchor={ROW}
      name="Worker"
      statusWord="Working"
      workspace={null}
      sessionId="s1"
      onClose={() => {}}
      onShowInCli={() => {}}
      manager={manager}
    />
  ) : null;
}

async function mount(tileShown: boolean, popupOpen = true) {
  const view = render(
    <>
      <Tile shown={tileShown} />
      <Popup open={popupOpen} />
    </>,
  );
  await act(async () => {
    await vi.waitFor(() => expect(manager.terminal("s1")).not.toBeNull());
  });
  return {
    tile: () => screen.getByTestId("tile"),
    popupSlot: () =>
      document.querySelector<HTMLElement>(".ag-quick-send-terminal > div") ?? undefined,
    rerender: (shown: boolean, open = true) =>
      view.rerender(
        <>
          <Tile shown={shown} />
          <Popup open={open} />
        </>,
      ),
  };
}

describe("the quick view and the CLI's tiles show one session live", () => {
  /** The popup's mirror, once its snapshot is in. */
  const mirrorIn = async (slot: () => HTMLElement | undefined) => {
    await act(async () => {
      await vi.waitFor(() => expect(manager.terminal("s1", slot()!)).not.toBeNull());
    });
    return manager.terminal("s1", slot()!)!;
  };

  it("a session shown in a tile stays in it, and the popup mirrors it live", async () => {
    const { tile, popupSlot } = await mount(true);
    expect(manager.holds("s1", tile())).toBe(true);
    const mirror = await mirrorIn(popupSlot);
    expect(popupSlot()!.contains(mirror.element!)).toBe(true);
    expect(tile().contains(manager.terminal("s1")!.element!)).toBe(true);
  });

  it("with the CLI column hidden, the popup shows the live terminal and gives it back on close", async () => {
    const { tile, popupSlot, rerender } = await mount(false);
    expect(popupSlot()).toBeDefined();
    expect(manager.holds("s1", popupSlot()!)).toBe(true);
    act(() => rerender(false, false));
    expect(manager.holds("s1", tile())).toBe(true);
  });

  it("a tile shown while the popup has its terminal takes it back, and the popup mirrors it", async () => {
    const { tile, popupSlot, rerender } = await mount(false);
    act(() => rerender(true));
    expect(manager.holds("s1", tile())).toBe(true);
    await mirrorIn(popupSlot);
  });

  it("the popup closed while a tile shows the session leaves the tile live", async () => {
    const { tile, popupSlot, rerender } = await mount(true);
    const slot = popupSlot()!;
    await mirrorIn(popupSlot);
    act(() => rerender(true, false));
    expect(manager.terminal("s1", slot)).toBeNull();
    expect(manager.holds("s1", tile())).toBe(true);
    expect(manager.holdsVisible("s1")).toBe(true);
  });

  const nextFrame = () =>
    act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

  it("a terminal typed into here that a shown tile takes keeps focus in that tile", async () => {
    const { tile, rerender } = await mount(false);
    manager.terminal("s1")!.textarea!.focus();
    act(() => rerender(true));
    await nextFrame();
    expect(tile().contains(document.activeElement)).toBe(true);
  });
});
