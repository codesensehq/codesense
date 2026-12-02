// SPDX-License-Identifier: MIT
/**
 * A terminal's PTY never moves between windows: the source window lets go of
 * its view and releases its display, and the target window attaches as a new
 * viewer, building its display from the host emulator's snapshot and then the
 * live stream. Output written while no window watches must reach the target.
 * Real `@xterm/xterm` displays and a fake terminal server running the worker's
 * own snapshot code; only the Tauri boundary is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeEventBus, FakeTerminalServer } from "./__test-utils__/fake-terminal-server";
import { createTerminalManager, type TerminalManager } from "./terminal-manager";
import { terminalDetachView } from "@/tauri/commands";

const h = vi.hoisted(() => ({
  bus: null as unknown as import("./__test-utils__/fake-terminal-server").FakeEventBus,
  server: null as unknown as import("./__test-utils__/fake-terminal-server").FakeTerminalServer,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) =>
    h.bus.listen(name, handler),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
const tauri = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => undefined),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: tauri.invoke,
}));
const transport = vi.hoisted(() => ({
  reserveTerminalStream: vi.fn(() => h.server.reserve()),
  subscribeTerminal: vi.fn((session: string, stream?: number) =>
    h.server.subscribe(session, stream),
  ),
  unsubscribeTerminal: vi.fn((stream: number) => h.server.unsubscribe(stream)),
  writePty: vi.fn(async () => {}),
  resizePty: vi.fn((session: string, cols: number, rows: number) =>
    h.server.resize(session, cols, rows),
  ),
}));
vi.mock(
  "@/features/viewer/lib/cli-workspace/transport/terminal-session-source",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/features/viewer/lib/cli-workspace/transport/terminal-session-source")
    >()),
    ...transport,
  }),
);

const OPTS = { fontSizePx: 13 };
const noWebgl = () => {
  throw new Error("no WebGL in tests");
};
/** A command that ends a session or its tab, which a move must never send. */
const ENDS_SESSION = /^terminal_close_|kill/;

let managers: TerminalManager[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  h.bus = new FakeEventBus();
  h.server = new FakeTerminalServer(h.bus);
});

afterEach(() => {
  for (const m of managers) m.dispose("s1");
  managers = [];
  document.body.innerHTML = "";
});

/** One window's terminal manager with `s1` shown in a slot of its own. */
async function windowShowing() {
  const m = createTerminalManager({ createWebgl: noWebgl });
  managers.push(m);
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  await m.ensure("s1", OPTS);
  m.attach("s1", slot, { focus: false });
  return { m, slot };
}

function textLines(lines: readonly string[]): string[] {
  return lines.map((line) => line.trimEnd()).filter((line) => line !== "");
}

describe("a terminal tile moved between windows", () => {
  it("replays the three chunks written between the source's detach and the target's attach", async () => {
    h.server.open("s1");
    h.server.produce("s1", "one\r\n");

    const source = await windowShowing();
    expect(textLines((await source.m.debugDump("s1")).lines)).toEqual(["one"]);
    expect(h.server.boundStreams()).toHaveLength(1);

    // The source lets go of its view and releases its display.
    source.m.detach("s1", source.slot);
    await terminalDetachView("s1");
    source.m.dispose("s1");
    await vi.waitFor(() => expect(h.server.boundStreams()).toHaveLength(0));

    // No window watches: the host's emulator still takes the output.
    h.server.produce("s1", "two\r\n");
    h.server.produce("s1", "three\r\n");
    h.server.produce("s1", "four\r\n");

    const target = await windowShowing();
    const dump = await target.m.debugDump("s1");
    expect(textLines(dump.lines)).toEqual(["one", "two", "three", "four"]);

    const commands = tauri.invoke.mock.calls.map(([command]) => command);
    expect(commands).toContain("terminal_detach_view");
    expect(commands.filter((command) => ENDS_SESSION.test(command))).toEqual([]);
  });
});
