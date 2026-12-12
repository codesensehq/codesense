// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { terminalFrameScheduler } from "@/shared/lib/frame-budget-scheduler";
import type { ReferenceBuffer } from "./buffer-dump";
import { loadPtylog, type PtylogFixture, type PtylogRecord } from "./__fixtures__/ptylog";
import { headlessFrom } from "./__test-utils__/headless-from";
import { FakeEventBus, FakeTerminalServer } from "./__test-utils__/fake-terminal-server";
import { chunked, paneSteps } from "./__test-utils__/pane-feed";
import {
  buildTerminalOptions,
  createTerminalManager,
  appRendererDeps,
  loadWebglRenderer,
  type DisplayDump,
  type TerminalManager,
  type TerminalManagerDeps,
} from "./terminal-manager";
import { onPersonInput } from "./person-input";
import { createTerminalRendererGate } from "./terminal-renderer";
import {
  installFakeCanvasContexts,
  restoreCanvasContexts,
} from "@/shared/lib/__test-utils__/webgl-addon-harness";
import {
  DEFAULT_MAC_OPTION_IS_META,
  DEFAULT_SCROLLBACK,
  MAX_SCROLLBACK,
  TERMINAL_FONT_FAMILY,
  TERMINAL_SCROLL_SENSITIVITY,
  TERMINAL_SMOOTH_SCROLL_DURATION_MS,
  scrollbackLines,
} from "./terminal-constants";
import { TERMINAL_THEME } from "@/features/viewer/components/terminal-constants";
import { SCROLLBACK_OPTIONS } from "@/shared/constants/settings-options";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { WebglAddon } from "@xterm/addon-webgl";

const fake = vi.hoisted(() => ({
  bus: null as unknown as import("./__test-utils__/fake-terminal-server").FakeEventBus,
  server: null as unknown as import("./__test-utils__/fake-terminal-server").FakeTerminalServer,
}));

const listen = vi.hoisted(() =>
  vi.fn((name: string, handler: (event: { payload: unknown }) => void) =>
    fake.bus.listen(name, handler),
  ),
);
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

const transport = vi.hoisted(() => ({
  reserveTerminalStream: vi.fn(() => fake.server.reserve()),
  subscribeTerminal: vi.fn((session: string, stream?: number) =>
    fake.server.subscribe(session, stream),
  ),
  unsubscribeTerminal: vi.fn((stream: number) => fake.server.unsubscribe(stream)),
  writePty: vi.fn(async () => {}),
  resizePty: vi.fn((session: string, cols: number, rows: number) =>
    fake.server.resize(session, cols, rows),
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

const clipboard = vi.hoisted(() => ({
  copySelectionToClipboard: vi.fn(async () => {}),
  pasteFromClipboard: vi.fn(async () => {}),
}));
vi.mock("./terminal-clipboard", () => clipboard);

const keyHandlers = vi.hoisted(() => ({
  options: [] as Array<
    import("@/shared/lib/terminal-key-handler").TerminalKeyHandlerOptions | undefined
  >,
  made: [] as Array<import("@/shared/lib/terminal-key-handler").TerminalKeyHandler>,
}));
vi.mock("@/shared/lib/terminal-key-handler", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/shared/lib/terminal-key-handler")>();
  return {
    ...original,
    createTerminalKeyHandler: (...args: Parameters<typeof original.createTerminalKeyHandler>) => {
      keyHandlers.options.push(args[1]);
      const made = original.createTerminalKeyHandler(...args);
      keyHandlers.made.push(made);
      return made;
    },
  };
});

const FAKE_TIMERS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: [
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ],
};

/** The reference terminals keep xterm's default history (1,000 lines); a parity
 *  check compares every row, so the display keeps the same. */
const OPTS = { fontSizePx: 13 };
const noWebgl: TerminalManagerDeps["createWebgl"] = () => {
  throw new Error("no WebGL in tests");
};

let managers: Array<{
  m: TerminalManager;
  sessions: Set<import("./terminal-display-reference").TerminalDisplayReference>;
}> = [];
function newManager(deps: TerminalManagerDeps = {}) {
  const m = createTerminalManager({ createWebgl: noWebgl, ...deps });
  const tracked = {
    m,
    sessions: new Set<import("./terminal-display-reference").TerminalDisplayReference>(),
  };
  managers.push(tracked);
  const ensure = m.ensure.bind(m);
  m.ensure = (sessionId, opts) => {
    tracked.sessions.add(sessionId);
    return ensure(sessionId, opts);
  };
  return m;
}

function slot(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

/** Run the clock until `pending` settles (a restore waits on xterm's parser,
 *  which runs on timers). */
async function until<T>(pending: Promise<T>): Promise<T> {
  let done = false;
  const settled = pending.finally(() => (done = true));
  for (let i = 0; i < 500 && !done; i++) await vi.advanceTimersByTimeAsync(10);
  return settled;
}

/** Let frames flush and xterm parse, then read the display's dump. */
async function dumped(m: TerminalManager, sessionId: string): Promise<DisplayDump> {
  let result: DisplayDump | null = null;
  const pending = m.debugDump(sessionId).then((d) => (result = d));
  for (let i = 0; i < 200 && !result; i++) await vi.advanceTimersByTimeAsync(20);
  await pending;
  return result!;
}

function bufferOf(dump: DisplayDump): ReferenceBuffer {
  const {
    instanceId: _i,
    created: _c,
    rebuilds: _r,
    restoredFromSnapshot: _s,
    appliedSeq: _a,
    appliedResizeGen: _g,
    ...buffer
  } = dump;
  return buffer;
}

/** A session "s1" opened fresh at the recordings' starting size. */
async function open(m: TerminalManager, sessionId = "s1") {
  fake.server.open(sessionId);
  const handle = await until(m.ensure(sessionId, OPTS));
  expect(handle?.outcome).toEqual({ kind: "attached" });
  return handle!;
}

/** Mulberry32: a seeded PRNG so a failing move sequence can be replayed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.bus = new FakeEventBus();
  fake.server = new FakeTerminalServer(fake.bus);
  vi.useFakeTimers(FAKE_TIMERS);
});

afterEach(() => {
  for (const { m, sessions } of managers) for (const s of sessions) m.dispose(s);
  managers = [];
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("terminal clipboard keys", () => {
  it("wires the shared clipboard helpers into the key handler", async () => {
    keyHandlers.options.length = 0;
    const m = newManager();
    await open(m);
    const term = m.terminal("s1")!;
    const options = keyHandlers.options.at(-1);
    options?.copySelection?.();
    expect(clipboard.copySelectionToClipboard).toHaveBeenCalledWith(term);
    options?.paste?.();
    expect(clipboard.pasteFromClipboard).toHaveBeenCalledWith(term);
  });
});

describe("a held key's repeat", () => {
  const backspace = () => new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace" });
  /** The writes a held Backspace makes over `ms`. */
  async function writesOver(ms: number) {
    transport.writePty.mockClear();
    await vi.advanceTimersByTimeAsync(ms);
    return transport.writePty.mock.calls.length;
  }

  it("stops when focus moves elsewhere in the app, with no keyup reaching the terminal", async () => {
    keyHandlers.made.length = 0;
    const m = newManager();
    await open(m);
    const where = slot();
    m.attach("s1", where, { focus: false, visible: true });
    keyHandlers.made.at(-1)!.handler(backspace());
    expect(await writesOver(700)).toBeGreaterThan(0);
    // A click on a note tile: focus leaves the terminal, and the keyup goes to the note.
    const note = document.body.appendChild(document.createElement("textarea"));
    where
      .querySelector(".cs-terminal-display")!
      .dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: note }));
    expect(await writesOver(300)).toBe(0);
    note.remove();
  });

  it("stops in a mirror too, on focus out and on the window's blur", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false, visible: true });
    const where = slot();
    keyHandlers.made.length = 0;
    m.attach("s1", where, { focus: false, visible: true, mirror: true });
    for (let i = 0; i < 200 && !m.terminal("s1", where); i++) await vi.advanceTimersByTimeAsync(10);
    const mirror = keyHandlers.made.at(-1)!;
    mirror.handler(backspace());
    expect(await writesOver(700)).toBeGreaterThan(0);
    where
      .querySelector(".cs-terminal-mirror")!
      .dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
    expect(await writesOver(300)).toBe(0);
    mirror.handler(backspace());
    expect(await writesOver(700)).toBeGreaterThan(0);
    window.dispatchEvent(new Event("blur"));
    expect(await writesOver(300)).toBe(0);
  });
});

describe("one session live in several views: the tab and a mirror", () => {
  /** The text of `term`'s buffer, once its writes are parsed. */
  async function textOf(term: import("@xterm/xterm").Terminal): Promise<string> {
    await vi.advanceTimersByTimeAsync(50);
    const b = term.buffer.active;
    return Array.from(
      { length: b.length },
      (_, i) => b.getLine(i)?.translateToString(true) ?? "",
    ).join("\n");
  }
  /** A mirror in `where`, once its snapshot is in. */
  async function mirrorIn(m: TerminalManager, where: HTMLElement) {
    m.attach("s1", where, { focus: false, visible: true, mirror: true });
    for (let i = 0; i < 200 && !m.terminal("s1", where); i++) await vi.advanceTimersByTimeAsync(10);
    return m.terminal("s1", where)!;
  }

  it("a mirror shows what the session showed before it opened, and its output after", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false, visible: true });
    fake.server.produce("s1", "before\r\n");
    await dumped(m, "s1");
    const mirror = await mirrorIn(m, slot());
    fake.server.produce("s1", "after\r\n");
    const text = await textOf(mirror);
    expect(text).toContain("before");
    expect(text).toContain("after");
    expect(await textOf(m.terminal("s1")!)).toContain("after");
  });

  it("input from each view reaches the session once", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false, visible: true });
    const mirror = await mirrorIn(m, slot());
    transport.writePty.mockClear();
    m.terminal("s1")!.input("from the tab\r", true);
    mirror.input("from the quick view\r", true);
    await vi.advanceTimersByTimeAsync(10);
    expect(transport.writePty.mock.calls).toEqual([
      ["s1", "from the tab\r"],
      ["s1", "from the quick view\r"],
    ]);
  });

  it("only the display answers a program's query", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false, visible: true });
    await mirrorIn(m, slot());
    transport.writePty.mockClear();
    fake.server.produce("s1", "\x1b[6n");
    await dumped(m, "s1");
    await vi.advanceTimersByTimeAsync(50);
    const replies = (transport.writePty.mock.calls as unknown as [string, string][]).filter(
      // eslint-disable-next-line no-control-regex
      ([, data]) => /\x1b\[\d+;\d+R/.test(data),
    );
    expect(replies).toHaveLength(1);
  });

  it("a mirror follows the PTY's size and never asks for one", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false, visible: true });
    const mirror = await mirrorIn(m, slot());
    transport.resizePty.mockClear();
    await fake.server.resize("s1", 100, 30);
    await vi.advanceTimersByTimeAsync(50);
    expect([mirror.cols, mirror.rows]).toEqual([100, 30]);
    expect(transport.resizePty).not.toHaveBeenCalled();
  });

  it("closing either view leaves the other live", async () => {
    const m = newManager();
    await open(m);
    const tab = slot();
    m.attach("s1", tab, { focus: false, visible: true });
    const quick = slot();
    const mirror = await mirrorIn(m, quick);
    // The tab closes: the quick view still gets output, and its input still goes through.
    m.detach("s1", tab);
    fake.server.produce("s1", "tab closed\r\n");
    expect(await textOf(mirror)).toContain("tab closed");
    transport.writePty.mockClear();
    mirror.input("still here\r", true);
    expect(transport.writePty).toHaveBeenCalledWith("s1", "still here\r");
    // The tab comes back and the quick view closes: the tab keeps going.
    m.attach("s1", tab, { focus: false, visible: true });
    m.detach("s1", quick);
    expect(m.terminal("s1", quick)).toBeNull();
    expect(quick.querySelector(".cs-terminal-mirror")).toBeNull();
    fake.server.produce("s1", "quick view closed\r\n");
    expect(await textOf(m.terminal("s1")!)).toContain("quick view closed");
  });
});

describe("one session in several views: the tab lends its display to the quick view", () => {
  const text = (m: TerminalManager) => {
    const b = m.terminal("s1")!.buffer.active;
    return Array.from(
      { length: b.length },
      (_, i) => b.getLine(i)?.translateToString(true) ?? "",
    ).join("\n");
  };

  it("the tab behind Chat lends it to the quick view and gets it back live", async () => {
    const m = newManager();
    await open(m);
    const tab = slot();
    m.attach("s1", tab, { focus: false, visible: false });
    const pop = slot();
    m.attach("s1", pop, { focus: false, visible: true, borrow: true });
    expect(m.holds("s1", pop)).toBe(true);
    fake.server.produce("s1", "while borrowed\r\n");
    transport.writePty.mockClear();
    m.terminal("s1")!.input("hi\r", true);
    expect(transport.writePty).toHaveBeenCalledTimes(1);
    m.detach("s1", pop);
    expect(m.holds("s1", tab)).toBe(true);
    const refresh = vi.spyOn(m.terminal("s1")!, "refresh");
    m.setVisible("s1", tab, true);
    expect(refresh).toHaveBeenCalled();
    expect(m.holdsVisible("s1")).toBe(true);
    expect(tab.contains(m.terminal("s1")!.element!)).toBe(true);
    fake.server.produce("s1", "after close\r\n");
    await dumped(m, "s1");
    expect(text(m)).toContain("while borrowed");
    expect(text(m)).toContain("after close");
  });

  it("the tab shown while the quick view has it takes it back, and the close changes nothing", async () => {
    const m = newManager();
    await open(m);
    const tab = slot();
    m.attach("s1", tab, { focus: false, visible: false });
    const pop = slot();
    m.attach("s1", pop, { focus: false, visible: true, borrow: true });
    m.setVisible("s1", tab, true);
    m.attach("s1", tab, { focus: false, visible: true });
    expect(m.holds("s1", tab)).toBe(true);
    m.detach("s1", pop);
    expect(m.holds("s1", tab)).toBe(true);
    expect(m.holdsVisible("s1")).toBe(true);
    fake.server.produce("s1", "after close\r\n");
    await dumped(m, "s1");
    expect(text(m)).toContain("after close");
  });

  it("the tab remounted while the quick view has it gets it back when the quick view closes", async () => {
    const m = newManager();
    await open(m);
    const tab = slot();
    m.attach("s1", tab, { focus: false, visible: false });
    const pop = slot();
    m.attach("s1", pop, { focus: false, visible: true, borrow: true });
    m.detach("s1", tab);
    tab.remove();
    const tab2 = slot();
    m.attach("s1", tab2, { focus: false, visible: false });
    m.detach("s1", pop);
    expect(m.holds("s1", tab2)).toBe(true);
    m.setVisible("s1", tab2, true);
    expect(m.holdsVisible("s1")).toBe(true);
    expect(tab2.contains(m.terminal("s1")!.element!)).toBe(true);
  });
});

describe("one display per session (I2)", () => {
  it("blinks the cursor only while the visible terminal has focus", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    const term = m.terminal("s1")!;
    expect(term.options.cursorBlink).toBe(false);
    m.attach("s1", target, { focus: false, visible: false });
    term.element!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(term.options.cursorBlink).toBe(false);
    m.setVisible("s1", target, true);
    term.element!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(term.options.cursorBlink).toBe(true);
    term.element!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(term.options.cursorBlink).toBe(false);
  });

  it("created_once_across_random_moves", async () => {
    const seed = Number(process.env.TERMINAL_MOVES_SEED ?? Date.now() % 2 ** 31);
    const random = prng(seed);
    const m = newManager();
    const first = await open(m);
    const element = m.terminal("s1")!.element;
    const slots = Array.from({ length: 5 }, slot);
    for (let move = 0; move < 200; move++) {
      const target = slots[Math.floor(random() * slots.length)];
      const kind = random();
      if (kind < 0.4) m.attach("s1", target, { focus: false });
      else if (kind < 0.7) m.detach("s1", target);
      else {
        // A remount: the slot unmounts, then a slot mounts and ensures again.
        m.detach("s1", target);
        await until(m.ensure("s1", OPTS));
        m.attach("s1", slots[Math.floor(random() * slots.length)], { focus: false });
      }
      const dump = await dumped(m, "s1");
      expect(
        { created: dump.created, instanceId: dump.instanceId },
        `seed ${seed}, move ${move}`,
      ).toEqual({ created: 1, instanceId: first.instanceId });
      expect(m.terminal("s1")!.element, `seed ${seed}, move ${move}`).toBe(element);
    }
  });

  it("out-of-order detach: slot A detaching after B attached leaves the display in B", async () => {
    const m = newManager();
    await open(m);
    const [a, b] = [slot(), slot()];
    m.attach("s1", a, { focus: false });
    m.attach("s1", b, { focus: false });
    m.detach("s1", a);
    expect(b.contains(m.terminal("s1")!.element!)).toBe(true);
    expect(a.childElementCount).toBe(0);
  });

  it("a borrowed display goes back to the slot it was borrowed from, shown as that slot now is", async () => {
    const m = newManager();
    await open(m);
    const [tab, popup] = [slot(), slot()];
    m.attach("s1", tab, { focus: false, visible: false });
    // The quick view borrows the display; the tab is shown meanwhile.
    m.attach("s1", popup, { focus: false, borrow: true });
    expect(m.holdsVisible("s1")).toBe(false);
    m.setVisible("s1", tab, true);
    expect(m.holdsVisible("s1")).toBe(true);
    m.detach("s1", popup);
    expect(m.holds("s1", tab)).toBe(true);
    expect(tab.contains(m.terminal("s1")!.element!)).toBe(true);
    expect((await dumped(m, "s1")).created).toBe(1);

    // A lender that left the page is skipped: the display parks.
    m.attach("s1", popup, { focus: false, borrow: true });
    tab.remove();
    m.detach("s1", popup);
    expect(m.holds("s1", tab)).toBe(false);
    expect(popup.childElementCount).toBe(0);
  });

  it("a lender that unmounts while lent out is not given the display back", async () => {
    const m = newManager();
    await open(m);
    const [tab, popup] = [slot(), slot()];
    m.attach("s1", tab, { focus: false });
    m.attach("s1", popup, { focus: false, borrow: true });
    m.detach("s1", tab);
    m.detach("s1", popup);
    expect(m.holds("s1", tab)).toBe(false);
    expect(tab.childElementCount).toBe(0);
  });

  it("a shown tile a grid cell took the display from gets it back when the cell lets go", async () => {
    const m = newManager();
    await open(m);
    const [tile, cell] = [slot(), slot()];
    m.attach("s1", tile, { focus: false });
    // The tab moves from its shown tile into a grid cell (or an expanded view): not a borrow.
    m.attach("s1", cell, { focus: false });
    expect(m.holds("s1", cell)).toBe(true);
    m.detach("s1", cell);
    expect(m.holds("s1", tile)).toBe(true);
    expect(tile.contains(m.terminal("s1")!.element!)).toBe(true);
    expect((await dumped(m, "s1")).created).toBe(1);
  });

  it("a hidden slot a shown one took the display from is not given it back: it parks", async () => {
    const m = newManager();
    await open(m);
    const [tile, cell] = [slot(), slot()];
    m.attach("s1", tile, { focus: false, visible: false });
    m.attach("s1", cell, { focus: false });
    m.detach("s1", cell);
    expect(m.holds("s1", tile)).toBe(false);
    expect(tile.childElementCount).toBe(0);
  });

  it("a lender given the display back while it is still being built keeps the focus it was owed", async () => {
    const m = newManager();
    fake.server.open("s1");
    const pending = m.ensure("s1", OPTS);
    const [tile, popup] = [slot(), slot()];
    // The tile asks for focus before the display exists; the quick view borrows it meanwhile.
    m.attach("s1", tile, { focus: true });
    m.attach("s1", popup, { focus: false, borrow: true });
    m.detach("s1", popup);
    await until(pending);
    await dumped(m, "s1");
    const term = m.terminal("s1")!;
    expect(tile.contains(term.element!)).toBe(true);
    expect(document.activeElement).toBe(term.textarea);
  });

  it("while borrowed, a hidden slot that mounts lends the display; a shown one takes it", async () => {
    const m = newManager();
    await open(m);
    const [popup, hidden, shown] = [slot(), slot(), slot()];
    m.attach("s1", popup, { focus: false, borrow: true });
    m.attach("s1", hidden, { focus: false, visible: false });
    expect(m.holds("s1", popup)).toBe(true);
    expect(m.holdsVisible("s1")).toBe(false);
    m.attach("s1", shown, { focus: false, visible: true });
    expect(m.holds("s1", shown)).toBe(true);
    expect(m.holdsVisible("s1")).toBe(true);
    // The displaced borrower's close gives nothing back.
    m.detach("s1", popup);
    expect(m.holds("s1", shown)).toBe(true);
  });

  it("a built display given back to its lender takes the focus the lender asked for", async () => {
    const m = newManager();
    await open(m);
    const [popup, tile] = [slot(), slot()];
    m.attach("s1", popup, { focus: false, borrow: true });
    // A hidden tile that asks for focus while the quick view has the display lends it.
    m.attach("s1", tile, { focus: true, visible: false });
    m.detach("s1", popup);
    const term = m.terminal("s1")!;
    expect(tile.contains(term.element!)).toBe(true);
    expect(document.activeElement).toBe(term.textarea);
  });

  it("a lender that left the page is dropped, and whether it is on screen is heard again", async () => {
    const m = newManager();
    await open(m);
    const [tab, popup, stray] = [slot(), slot(), slot()];
    m.attach("s1", tab, { focus: false });
    m.attach("s1", popup, { focus: false, borrow: true });
    expect(m.holdsVisible("s1")).toBe(true);
    const heard = vi.fn();
    const unwatch = m.watchShown("s1", heard);
    // The tab leaves the page without letting go; the next slot that does prunes it.
    tab.remove();
    m.detach("s1", stray);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(m.holdsVisible("s1")).toBe(false);
    m.detach("s1", popup);
    expect(popup.childElementCount).toBe(0);
    unwatch();
  });

  it("a lender that leaves the page while lent out is heard within a frame, with no slot letting go", async () => {
    const m = newManager();
    await open(m);
    const [tab, popup] = [slot(), slot()];
    m.attach("s1", tab, { focus: false });
    m.attach("s1", popup, { focus: false, borrow: true });
    const heard = vi.fn();
    const unwatch = m.watchShown("s1", heard);
    // Its tile's subtree goes: nothing calls detach for the tab yet. The page is checked once a
    // frame, however many changes it had.
    tab.remove();
    document.body.appendChild(document.createElement("div")).remove();
    await Promise.resolve();
    expect(heard).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(m.holdsVisible("s1")).toBe(false);
    m.detach("s1", popup);
    unwatch();
  });

  it("given back to a lender owed focus, it leaves focus where the close put it (the row)", async () => {
    const m = newManager();
    await open(m);
    const [popup, tile] = [slot(), slot()];
    m.attach("s1", popup, { focus: false, borrow: true });
    m.attach("s1", tile, { focus: true, visible: false });
    // The quick view's Escape gives focus back to its row before the popup lets go.
    const row = document.createElement("button");
    document.body.appendChild(row);
    row.focus();
    m.detach("s1", popup);
    expect(tile.contains(m.terminal("s1")!.element!)).toBe(true);
    expect(document.activeElement).toBe(row);
    row.remove();
  });

  it("watchShown hears only its session, and only when whether it is on screen changes", async () => {
    const m = newManager();
    await open(m);
    await open(m, "s2");
    const [tile, other, stray] = [slot(), slot(), slot()];
    const heard = vi.fn();
    const unwatch = m.watchShown("s1", heard);
    m.attach("s2", other, { focus: false });
    expect(heard).not.toHaveBeenCalled();
    m.attach("s1", tile, { focus: false, visible: false });
    expect(heard).not.toHaveBeenCalled();
    m.setVisible("s1", tile, true);
    expect(heard).toHaveBeenCalledTimes(1);
    // A slot that does not hold the display letting go changes nothing.
    m.detach("s1", stray);
    m.setVisible("s1", tile, true);
    expect(heard).toHaveBeenCalledTimes(1);
    m.detach("s1", tile);
    expect(heard).toHaveBeenCalledTimes(2);
    unwatch();
    m.attach("s1", tile, { focus: false });
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("redraws a shown display when the page becomes visible, and only a shown one", async () => {
    const m = newManager();
    await open(m);
    await open(m, "s2");
    m.attach("s1", slot(), { focus: false, visible: true });
    m.attach("s2", slot(), { focus: false, visible: false });
    const shownRefresh = vi.spyOn(m.terminal("s1")!, "refresh");
    const hiddenRefresh = vi.spyOn(m.terminal("s2")!, "refresh");
    const visibility = vi.spyOn(document, "visibilityState", "get");
    try {
      // Hidden first (the window before boot shows it), then visible.
      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(50);
      expect(shownRefresh).not.toHaveBeenCalled();
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(50);
      const term = m.terminal("s1")!;
      expect(shownRefresh).toHaveBeenCalledWith(0, term.rows - 1);
      expect(hiddenRefresh).not.toHaveBeenCalled();
    } finally {
      visibility.mockRestore();
    }
  });

  it("holdsVisible: a shown tile holds it on screen; a hidden one or a parked display does not", async () => {
    const m = newManager();
    await open(m);
    const tile = slot();
    const heard = vi.fn();
    const unwatch = m.watchShown("s1", heard);
    expect(m.holdsVisible("s1")).toBe(false);
    m.attach("s1", tile, { focus: false, visible: true });
    expect(m.holdsVisible("s1")).toBe(true);
    m.setVisible("s1", tile, false);
    expect(m.holdsVisible("s1")).toBe(false);
    expect(heard).toHaveBeenCalled();
    unwatch();
  });

  it("dispose rules: hide parks; a new process life rebuilds once; close disposes", async () => {
    const m = newManager();
    const first = await open(m);
    const a = slot();
    m.attach("s1", a, { focus: false });
    // Hide (the slot goes away) parks the display; the next show is the same one.
    m.detach("s1", a);
    const shown = await until(m.ensure("s1", OPTS));
    m.attach("s1", slot(), { focus: false });
    expect(shown?.instanceId).toBe(first.instanceId);
    expect((await dumped(m, "s1")).created).toBe(1);

    // Restart in place: the tab's life changes → exactly one rebuild.
    const respawned = await until(m.ensure("s1", { ...OPTS, life: 1 }));
    expect(respawned?.instanceId).not.toBe(first.instanceId);
    const dump = await dumped(m, "s1");
    expect(dump).toMatchObject({ created: 2, rebuilds: 1 });
    await until(m.ensure("s1", { ...OPTS, life: 1 }));
    expect((await dumped(m, "s1")).created).toBe(2);

    m.dispose("s1");
    expect(m.terminal("s1")).toBeNull();
    expect(fake.server.boundStreams()).toEqual([]);
  });

  it("logs one `terminal display created` line per new Terminal, with its reason", async () => {
    const { logger } = await import("@/shared/lib/logger");
    const info = vi.spyOn(logger, "info");
    const m = newManager();
    await open(m);
    for (let i = 0; i < 5; i++) {
      m.attach("s1", slot(), { focus: false });
      await until(m.ensure("s1", OPTS));
    }
    await until(m.ensure("s1", { ...OPTS, life: 1 }));
    const created = info.mock.calls
      .map(([, line]) => String(line))
      .filter((line) => line.startsWith("terminal display created"));
    expect(created).toEqual([
      "terminal display created: session_id=s1 reason=first",
      "terminal display created: session_id=s1 reason=respawn",
    ]);
  });
});

describe("a parked display matches the reference (I4)", () => {
  const references = new Map<PtylogFixture, ReferenceBuffer>();
  beforeEach(async () => {
    vi.useRealTimers();
    for (const name of ["codex-tui", "claude-ink", "append-only"] as const) {
      if (!references.has(name)) references.set(name, await headlessFrom(name));
    }
    vi.useFakeTimers(FAKE_TIMERS);
  });

  /** Stream `name` into a display: attached for the first of three chunks,
   *  parked 5 s, the rest fed while parked, then attached again. With
   *  `rebuildOnAttach` every attach disposes the display and restores it from
   *  the host snapshot. */
  async function streamParkedMidway(
    name: PtylogFixture,
    opts: { rebuildOnAttach?: boolean; showBetweenChunks?: boolean } = {},
  ): Promise<ReferenceBuffer> {
    const m = newManager();
    await open(m);
    const attach = async (target: HTMLElement) => {
      if (opts.rebuildOnAttach) {
        m.dispose("s1");
        await until(m.ensure("s1", OPTS));
      }
      m.attach("s1", target, { focus: false });
    };
    const a = slot();
    await attach(a);
    const chunks = chunked(paneSteps(loadPtylog(name)), 3);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const [index, chunk] of chunks.entries()) {
      for (const step of chunk) {
        if (step.kind === "output") fake.server.produce("s1", step.data);
        else m.requestResize("s1", step.cols, step.rows);
      }
      if (index === 0) {
        m.detach("s1", a);
        await vi.advanceTimersByTimeAsync(5000);
      } else if (opts.showBetweenChunks && index < chunks.length - 1) {
        await attach(a);
        await dumped(m, "s1");
        m.detach("s1", a);
      }
    }
    await attach(a);
    return bufferOf(await dumped(m, "s1"));
  }

  it.each(["codex-tui", "claude-ink", "append-only"] as const)(
    "parked_display_matches_reference_on_cursor_addressed_fixture: %s",
    async (name) => {
      expect(await streamParkedMidway(name)).toEqual(references.get(name));
      expect(
        await streamParkedMidway(name, { showBetweenChunks: true }),
        "shown between chunks too",
      ).toEqual(references.get(name));
    },
  );

  it.each(["codex-tui", "claude-ink", "append-only"] as const)(
    "a display restored from the snapshot on every attach matches too: %s",
    async (name) => {
      expect(await streamParkedMidway(name, { rebuildOnAttach: true })).toEqual(
        references.get(name),
      );
    },
  );

  it("a display parked inside the alternate screen replays to the same buffer", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    const steps = paneSteps(loadPtylog("codex-tui"));
    const cut = Math.floor(steps.length / 2);
    const play = (part: typeof steps) => {
      for (const step of part) {
        if (step.kind === "output") fake.server.produce("s1", step.data);
        else m.requestResize("s1", step.cols, step.rows);
      }
    };
    play(steps.slice(0, cut));
    expect((await dumped(m, "s1")).activeBuffer).toBe("alternate");
    m.detach("s1", target);
    play(steps.slice(cut));
    await vi.advanceTimersByTimeAsync(5000);
    m.attach("s1", target, { focus: false });
    expect(bufferOf(await dumped(m, "s1"))).toEqual(references.get("codex-tui"));
  });

  it("answers a terminal query that arrives while parked, before the next show", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    m.detach("s1", target);
    transport.writePty.mockClear();
    fake.server.produce("s1", "before\r\n\x1b[6n");
    await vi.advanceTimersByTimeAsync(200);
    expect(transport.writePty).toHaveBeenCalledWith(
      "s1",
      // eslint-disable-next-line no-control-regex
      expect.stringMatching(/^\x1b\[\d+;\d+R$/),
    );
    const replies = transport.writePty.mock.calls.length;
    m.attach("s1", target, { focus: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(transport.writePty.mock.calls).toHaveLength(replies);
  });

  it("counts the output a parked display holds in the memory estimate", async () => {
    const m = newManager();
    await open(m);
    const before = m.memory().estimatedBytes;
    fake.server.produce("s1", "y".repeat(10_000));
    await vi.advanceTimersByTimeAsync(200);
    expect(m.memory().estimatedBytes).toBe(before + 20_000);
  });

  it("answers a query split across two parked chunks", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    m.detach("s1", target);
    transport.writePty.mockClear();
    fake.server.produce("s1", "text\x1b[");
    await vi.advanceTimersByTimeAsync(100);
    expect(transport.writePty).not.toHaveBeenCalled();
    fake.server.produce("s1", "6n");
    await vi.advanceTimersByTimeAsync(200);
    expect(transport.writePty).toHaveBeenCalledTimes(1);
  });

  it("a plain chunk after an answered query is not written while parked", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    m.detach("s1", target);
    fake.server.produce("s1", "ask\x1b[6n");
    await vi.advanceTimersByTimeAsync(200);
    const writes = vi.spyOn(m.terminal("s1")!, "write");
    fake.server.produce("s1", "plain\r\n");
    await vi.advanceTimersByTimeAsync(200);
    expect(writes).not.toHaveBeenCalled();
  });

  it("detaching a display whose pending output overflows the ring leaves nothing in the parking container", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    // No frame has run: the output is still in the coalescer when the tab hides.
    fake.server.produce("s1", "z".repeat(2 * 1024 * 1024 + 1));
    m.detach("s1", target);
    expect(m.terminal("s1")).toBeNull();
    expect(document.getElementById("cs-terminal-parking")?.childElementCount ?? 0).toBe(0);
  });

  it("a display lent to the quick view parses while a hidden lender waits", async () => {
    const m = newManager();
    await open(m);
    const [tab, popup] = [slot(), slot()];
    m.attach("s1", tab, { focus: false, visible: false });
    m.attach("s1", popup, { focus: false, borrow: true });
    expect(m.holdsVisible("s1")).toBe(false);
    const writes = vi.spyOn(m.terminal("s1")!, "write");
    fake.server.produce("s1", "live in the quick view\r\n");
    await vi.advanceTimersByTimeAsync(200);
    expect(writes).toHaveBeenCalled();
    expect((await dumped(m, "s1")).lines[0]).toBe("live in the quick view");
  });

  it("a parked ring that overflows releases the display; the show rebuilds it to the same buffer", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    const first = m.terminal("s1")!;
    m.detach("s1", target);
    const line = `${"x".repeat(999)}\r\n`;
    for (let i = 0; i < 2200; i++) fake.server.produce("s1", line);
    fake.server.produce("s1", "END\r\n");
    await vi.advanceTimersByTimeAsync(200);
    expect(m.terminal("s1")).toBeNull();
    m.attach("s1", target, { focus: false });
    for (let i = 0; i < 500 && !m.terminal("s1"); i++) await vi.advanceTimersByTimeAsync(10);
    const dump = await dumped(m, "s1");
    expect(m.terminal("s1")).not.toBe(first);
    expect(dump.lines.filter((l) => l === "END")).toHaveLength(1);
    expect(dump.lines.at(-1)).toBe("");
    expect(dump.appliedSeq).toBe(fake.server.seqOf("s1"));
  });

  it("does not parse parked output and catches up when shown", async () => {
    let writes = 0;
    const m = newManager({
      applyOutput: (term, data, parsed) => {
        writes++;
        term.write(data, parsed);
      },
    });
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false });
    vi.useRealTimers();
    const expected = await headlessFrom("tui-fixture");
    vi.useFakeTimers(FAKE_TIMERS);
    const records = loadPtylog("tui-fixture");
    m.detach("s1", target);
    const before = writes;
    for (const step of paneSteps(records)) {
      if (step.kind === "output") fake.server.produce("s1", step.data);
      else m.requestResize("s1", step.cols, step.rows);
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toBe(before);
    m.attach("s1", target, { focus: false });
    expect(bufferOf(await dumped(m, "s1"))).toEqual(expected);
  });
});

describe("a covered display keeps every line while parked", () => {
  it("holds numbered output in order and shows all of it at the same size", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false, visible: true });
    const size = m.size("s1");
    m.setVisible("s1", target, false);
    for (let i = 1; i <= 300; i++) fake.server.produce("s1", `line ${i}\r\n`);
    await vi.advanceTimersByTimeAsync(200);
    m.setVisible("s1", target, true);
    const dump = await dumped(m, "s1");
    const numbered = dump.lines.filter((l) => l.startsWith("line "));
    expect(numbered).toEqual(Array.from({ length: 300 }, (_, i) => `line ${i + 1}`));
    expect(m.size("s1")).toEqual(size);
  });
});

describe("flipping a tab between its chat and its CLI", () => {
  it("five flips under the ring cap write each held chunk once, with no rebuild or replay", async () => {
    const written: string[] = [];
    const m = newManager({
      applyOutput: (term, data, parsed) => {
        written.push(data);
        term.write(data, parsed);
      },
    });
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false, visible: true });
    const term = m.terminal("s1");
    const before = await dumped(m, "s1");
    written.length = 0;
    const produced: string[] = [];
    for (let flip = 1; flip <= 5; flip++) {
      // The chat covers the tab: the display parks and holds what arrives.
      m.setVisible("s1", target, false);
      for (let i = 1; i <= 40; i++) {
        const chunk = `flip ${flip} line ${i}\r\n`;
        produced.push(chunk);
        fake.server.produce("s1", chunk);
      }
      await vi.advanceTimersByTimeAsync(50);
      // Back on the CLI: the held output is written once, into the same display.
      m.setVisible("s1", target, true);
      await vi.advanceTimersByTimeAsync(50);
    }
    const after = await dumped(m, "s1");
    expect(m.terminal("s1")).toBe(term);
    expect(after.rebuilds).toBe(before.rebuilds);
    expect(after.created).toBe(before.created);
    expect(after.restoredFromSnapshot).toBe(before.restoredFromSnapshot);
    expect(written.join("")).toBe(produced.join(""));
    expect(after.appliedSeq).toBe(fake.server.seqOf("s1"));
  });
});

describe("output held while a display is parked", () => {
  async function parked() {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false, visible: true });
    m.setVisible("s1", target, false);
    return { m, target };
  }

  it("counts the lines that arrive while parked, and none while shown", async () => {
    const m = newManager();
    await open(m);
    const target = slot();
    m.attach("s1", target, { focus: false, visible: true });
    fake.server.produce("s1", "shown\r\n");
    await vi.advanceTimersByTimeAsync(100);
    expect(m.heldLines("s1")).toBe(0);
    m.setVisible("s1", target, false);
    fake.server.produce("s1", "a\r\nb\r\n");
    fake.server.produce("s1", "c\r\n");
    await vi.advanceTimersByTimeAsync(100);
    expect(m.heldLines("s1")).toBe(3);
  });

  it("resets only when the display is shown", async () => {
    const { m, target } = await parked();
    fake.server.produce("s1", "a\r\nb\r\n");
    await vi.advanceTimersByTimeAsync(100);
    expect(m.heldLines("s1")).toBe(2);
    m.setVisible("s1", target, true);
    expect(m.heldLines("s1")).toBe(0);
  });

  it("survives a terminal query that drains the parked ring", async () => {
    const { m } = await parked();
    fake.server.produce("s1", "a\r\nb\r\n\x1b[6n");
    await vi.advanceTimersByTimeAsync(200);
    expect(m.heldLines("s1")).toBe(2);
  });

  it("survives an overflow that releases the display", async () => {
    const { m, target } = await parked();
    const line = `${"x".repeat(999)}\r\n`;
    for (let i = 0; i < 2200; i++) fake.server.produce("s1", line);
    await vi.advanceTimersByTimeAsync(200);
    expect(m.terminal("s1")).toBeNull();
    // Lines after the overflow have nowhere to go: the display is already released.
    expect(m.heldLines("s1")).toBeGreaterThan(1900);
    m.attach("s1", target, { focus: false });
    expect(m.heldLines("s1")).toBe(0);
  });

  it("notifies at most once per frame", async () => {
    const { m, target } = await parked();
    const seen = vi.fn();
    const stop = m.watchHeld("s1", seen);
    for (let i = 0; i < 50; i++) fake.server.produce("s1", `l${i}\r\n`);
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(seen).toHaveBeenCalledTimes(1);
    m.setVisible("s1", target, true);
    await vi.advanceTimersByTimeAsync(20);
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
    m.setVisible("s1", target, false);
    fake.server.produce("s1", "more\r\n");
    await vi.advanceTimersByTimeAsync(20);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe("scroll position survives a park (AC-7)", () => {
  async function scrolledDisplay(scrollback: number) {
    const m = newManager();
    fake.server.open("s1", { cols: 80, rows: 24, scrollback });
    await until(m.ensure("s1", OPTS));
    const a = slot();
    m.attach("s1", a, { focus: false });
    return { m, a };
  }
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `line ${from + i}\r\n`).join("");

  it("a display scrolled up keeps its top line and thumb; one at the bottom follows output", async () => {
    const { m, a } = await scrolledDisplay(5000);
    fake.server.produce("s1", lines(0, 400));
    await dumped(m, "s1");
    const term = m.terminal("s1")!;
    // The glide animates on real time; the position is what's under test.
    term.options.smoothScrollDuration = 0;
    term.scrollLines(-150);
    await vi.advanceTimersByTimeAsync(500); // the smooth-scroll glide
    const viewportY = term.buffer.active.viewportY;
    const thumb = viewportY / term.buffer.active.baseY;
    m.detach("s1", a);
    fake.server.produce("s1", lines(400, 450));
    await vi.advanceTimersByTimeAsync(2000);
    m.attach("s1", a, { focus: false });
    await dumped(m, "s1");
    expect(term.buffer.active.viewportY).toBe(viewportY);
    expect(term.buffer.active.getLine(viewportY)?.translateToString(true)).toBe(
      `line ${viewportY}`,
    );
    // The thumb sits at the same line; the content below it grew.
    expect(term.buffer.active.viewportY / term.buffer.active.baseY).toBeLessThan(thumb);

    term.scrollToBottom();
    await vi.advanceTimersByTimeAsync(500);
    m.detach("s1", a);
    fake.server.produce("s1", lines(450, 500));
    await vi.advanceTimersByTimeAsync(2000);
    m.attach("s1", a, { focus: false });
    await dumped(m, "s1");
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
    expect(term.buffer.active.getLine(term.buffer.active.baseY + 22)?.translateToString(true)).toBe(
      "line 499",
    );
  });

  it("with a full scrollback the same top line (by text) stays on top", async () => {
    const { m, a } = await scrolledDisplay(200);
    fake.server.produce("s1", lines(0, 400));
    await dumped(m, "s1");
    const term = m.terminal("s1")!;
    term.options.smoothScrollDuration = 0;
    term.scrollLines(-100);
    await vi.advanceTimersByTimeAsync(500);
    const top = term.buffer.active.getLine(term.buffer.active.viewportY)!.translateToString(true);
    m.detach("s1", a);
    fake.server.produce("s1", lines(400, 420));
    await vi.advanceTimersByTimeAsync(2000);
    m.attach("s1", a, { focus: false });
    await dumped(m, "s1");
    const now = term.buffer.active.getLine(term.buffer.active.viewportY)!.translateToString(true);
    expect(now).toBe(top);
  });
});

describe("focus on attach (AC-8)", () => {
  it.each(["direct", "borrowed", "hidden lender"])(
    "%s restore rechecks focus permission only when the display is placed",
    async (path) => {
      const m = newManager();
      fake.server.open("s1");
      fake.server.holdSubscribes = true;
      const pending = m.ensure("s1", OPTS);
      const [tile, popup] = [slot(), slot()];
      let permitted = true;
      const policy = vi.fn(() => permitted);
      if (path === "hidden lender") {
        m.attach("s1", popup, { focus: false, borrow: true });
        m.attach("s1", tile, { focus: policy, visible: false });
      } else {
        m.attach("s1", tile, { focus: policy });
        if (path === "borrowed") m.attach("s1", popup, { focus: false, borrow: true });
      }
      if (path !== "direct") m.detach("s1", popup);
      await vi.advanceTimersByTimeAsync(20);
      expect(m.terminal("s1")).toBeNull();
      expect(policy).not.toHaveBeenCalled();
      permitted = false;
      fake.server.releaseSubscribes();
      await until(pending);
      const term = m.terminal("s1")!;
      expect(tile.contains(term.element!)).toBe(true);
      expect(policy).toHaveBeenCalledOnce();
      expect(document.activeElement).not.toBe(term.textarea);
    },
  );

  it("a queued focus request keeps its live permission until restore", async () => {
    const m = newManager();
    fake.server.open("s1");
    fake.server.holdSubscribes = true;
    const pending = m.ensure("s1", OPTS);
    m.attach("s1", slot(), { focus: false });
    let permitted = true;
    const policy = vi.fn(() => permitted);
    m.focus("s1", policy);
    await vi.advanceTimersByTimeAsync(20);
    expect(policy).not.toHaveBeenCalled();
    permitted = false;
    fake.server.releaseSubscribes();
    await until(pending);
    expect(policy).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(m.terminal("s1")!.textarea);
  });

  it("a still-current live permission focuses the restored display", async () => {
    const m = newManager();
    fake.server.open("s1");
    const pending = m.ensure("s1", OPTS);
    const policy = vi.fn(() => true);
    m.attach("s1", slot(), { focus: policy });
    expect(policy).not.toHaveBeenCalled();
    await until(pending);
    expect(policy).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(m.terminal("s1")!.textarea);
  });

  it("an active slot takes focus and typing reaches the PTY; an inactive one does not steal it", async () => {
    const m = newManager();
    await open(m);
    const elsewhere = document.createElement("input");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    m.attach("s1", slot(), { focus: false });
    expect(document.activeElement).toBe(elsewhere);
    m.attach("s1", slot(), { focus: true });
    const term = m.terminal("s1")!;
    expect(document.activeElement).toBe(term.textarea);
    term.input("ls\r", true);
    expect(transport.writePty).toHaveBeenCalledWith("s1", "ls\r");
  });

  it("tells who listens for a person's input of the session typed into, not of a report", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: true });
    const heard = vi.fn();
    const stop = onPersonInput(heard);
    const term = m.terminal("s1")!;
    term.input("\x1b[I", false);
    expect(heard).not.toHaveBeenCalled();
    term.input("1", true);
    stop();
    expect(heard).toHaveBeenCalledExactlyOnceWith("s1");
  });
});

describe("apply pipeline (§3.6)", () => {
  /** xterm's write buffer, held by hand: the bytes are handed over but not
   *  parsed until the test releases them. */
  function heldWrites() {
    const held: Array<() => void> = [];
    const applyOutput: TerminalManagerDeps["applyOutput"] = (term, data, parsed) =>
      held.push(() => term.write(data, parsed));
    return { held, applyOutput };
  }

  it("applied_seq_is_parse_complete", async () => {
    const { held, applyOutput } = heldWrites();
    const m = newManager({ applyOutput });
    fake.server.open("s1");
    const opening = m.ensure("s1", OPTS);
    await vi.advanceTimersByTimeAsync(50);
    held.splice(0).forEach((f) => f());
    await until(opening);
    m.attach("s1", slot(), { focus: false });
    fake.server.produce("s1", "before\r\n");
    await vi.advanceTimersByTimeAsync(50);
    held.splice(0).forEach((f) => f());
    const bufferBefore = (await dumped(m, "s1")).lines;
    const seqBefore = m.appliedSeq("s1");
    expect(seqBefore).toBe(8);

    fake.server.produce("s1", "after\r\n");
    await vi.advanceTimersByTimeAsync(50); // the frame flushes: write called, parse held
    const term = m.terminal("s1")!;
    // Mid-write: position and buffer are both the previous ones, never a mix.
    expect(m.appliedSeq("s1")).toBe(seqBefore);
    expect(term.buffer.active.getLine(1)?.translateToString(true)).toBe(bufferBefore[1]);
    let dump: DisplayDump | null = null;
    void m.debugDump("s1").then((d) => (dump = d));
    await vi.advanceTimersByTimeAsync(50);
    expect(dump).toBeNull(); // queued behind the pending write
    held.splice(0).forEach((f) => f());
    await vi.advanceTimersByTimeAsync(50);
    expect(dump!.appliedSeq).toBe(fake.server.seqOf("s1"));
    expect(dump!.lines[1]).toBe("after");
  });

  it("a coalesced chunk still waiting for its frame is parsed before a queued dump", async () => {
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false });
    fake.server.produce("s1", "pending\r\n");
    // No frame has run: the chunk sits in the coalescer.
    const dump = await dumped(m, "s1");
    expect(dump.lines[0]).toBe("pending");
    expect(dump.appliedSeq).toBe(fake.server.seqOf("s1"));
  });

  it("does not stamp agent activity from individual PTY chunks", async () => {
    const recordOutput = vi.spyOn(useAgentStateStore.getState(), "recordOutput");
    const m = newManager();
    await open(m);
    m.attach("s1", slot(), { focus: false });
    fake.server.produce("s1", "one");
    fake.server.produce("s1", "two");
    await dumped(m, "s1");
    expect(recordOutput).not.toHaveBeenCalled();
  });

  describe("teeth", () => {
    it("advancing appliedSeq when write is called (not parsed) shows a seq ahead of its buffer", async () => {
      const held: Array<() => void> = [];
      const m = newManager({
        applyOutput: (term, data, parsed) => {
          parsed();
          held.push(() => term.write(data));
        },
      });
      fake.server.open("s1");
      const opening = m.ensure("s1", OPTS);
      await vi.advanceTimersByTimeAsync(20);
      held.splice(0).forEach((f) => f());
      await until(opening);
      m.attach("s1", slot(), { focus: false });
      fake.server.produce("s1", "after\r\n");
      await vi.advanceTimersByTimeAsync(20);
      const term = m.terminal("s1")!;
      const parsedLine = term.buffer.active.getLine(0)?.translateToString(true);
      expect(m.appliedSeq("s1")).toBe(fake.server.seqOf("s1"));
      expect(parsedLine).not.toBe("after");
    });
  });
});

describe("streams lost (reconnect)", () => {
  it("streams_lost_rebuilds_once", async () => {
    const { logger } = await import("@/shared/lib/logger");
    const info = vi.spyOn(logger, "info");
    const records = loadPtylog("append-only");
    const steps = paneSteps(records);
    const half = Math.floor(steps.length / 2);
    const m = newManager();
    await open(m);
    const a = slot();
    m.attach("s1", a, { focus: false });
    const feed = (from: number, to: number) => {
      for (const step of steps.slice(from, to)) {
        if (step.kind === "output") fake.server.produce("s1", step.data);
        else m.requestResize("s1", step.cols, step.rows);
      }
    };
    feed(0, half);
    await dumped(m, "s1");
    const [lost] = fake.server.boundStreams();
    transport.reserveTerminalStream.mockClear();
    transport.subscribeTerminal.mockClear();
    fake.server.loseStreams([lost]);
    await vi.advanceTimersByTimeAsync(50);
    expect(transport.unsubscribeTerminal).toHaveBeenCalledWith(lost);
    const [fresh] = fake.server.boundStreams();
    expect(fresh).not.toBe(lost);
    // Reserved, then listened on, then subscribed on that id.
    expect(transport.subscribeTerminal).toHaveBeenCalledWith("s1", fresh);
    feed(half, steps.length);
    const dump = await dumped(m, "s1");
    expect(dump).toMatchObject({ created: 2, rebuilds: 1 });
    expect(a.contains(m.terminal("s1")!.element!)).toBe(true);
    expect(info.mock.calls.filter(([, l]) => String(l).includes("reason=reconnect"))).toHaveLength(
      1,
    );
    expect(bufferOf(dump)).toEqual(await headlessFromReal("append-only"));
    expect(listen.mock.calls.map(([name]) => name)).not.toContain("pty-data");
  });
});

async function headlessFromReal(name: PtylogFixture | PtylogRecord[]) {
  vi.useRealTimers();
  try {
    return await headlessFrom(name);
  } finally {
    vi.useFakeTimers(FAKE_TIMERS);
  }
}

describe("WebGL lease (I7)", () => {
  interface StubAddon {
    loss: (() => void) | null;
    live: boolean;
  }
  function stubWebgl() {
    const addons: StubAddon[] = [];
    const create = () => {
      const a = {
        loss: null as (() => void) | null,
        live: true,
        activate: vi.fn(),
        dispose: vi.fn(() => {
          a.live = false;
        }),
        onContextLoss: (cb: () => void) => {
          a.loss = cb;
          return { dispose: () => {} };
        },
      };
      addons.push(a);
      return a as unknown as WebglAddon;
    };
    return { addons, create, live: () => addons.filter((a) => a.live) };
  }
  const frames = (n = 3) => vi.advanceTimersByTimeAsync(16 * n);
  // The shared frame scheduler outlives each test's fake clock: drain it so a
  // frame an earlier test left pending does not stall this one.
  beforeEach(() => terminalFrameScheduler.flush());

  it("switches the theme with 20 live terminals under 100 ms without losing a context", async () => {
    const { applyTheme } = await import("@/themes/runtime");
    const { resolveTerminalTheme } = await import("@/themes/terminal");
    const { LiveHub } = await import("@/features/dashboard/lib/live-hub");
    const hub = new LiveHub({
      read: async () => {
        throw new Error("unexpected backend theme read");
      },
      listen: async () => () => {},
      readUi: async () => ({}),
      writeUi: async (_, v) => v,
    });
    const gl = stubWebgl(),
      m = newManager({ createWebgl: gl.create });
    for (let i = 0; i < 20; i++) {
      await open(m, `perf${i}`);
      m.attach(`perf${i}`, slot(), { focus: false });
    }
    await frames();
    applyTheme("codesense", "light");
    const live = gl.live().slice();
    const start = performance.now();
    applyTheme("nord", "dark");
    hub.publishTheme("nord", "dark");
    const config = resolveTerminalTheme("match-app", "nord", "dark");
    for (let i = 0; i < 20; i++)
      m.setAppearance(`perf${i}`, { fontSizePx: 13, themeConfig: config });
    const elapsed = performance.now() - start;
    process.stdout.write(
      `Theme switch, 20 live terminals: ${elapsed.toFixed(2)} ms; ${live.length} WebGL leases retained\n`,
    );
    expect(elapsed).toBeLessThan(100);
    expect(gl.live()).toEqual(live);
    for (let i = 0; i < 20; i++) expect(m.terminal(`perf${i}`)!.options.theme).toBe(config.theme);
    hub.dispose();
    applyTheme("codesense", "light");
  });

  it("shown displays borrow at most 10 contexts; a closed one hands its lease on", async () => {
    const gl = stubWebgl();
    const m = newManager({ createWebgl: gl.create });
    for (let i = 0; i < 12; i++) {
      await open(m, `s${i}`);
      m.attach(`s${i}`, slot(), { focus: false });
    }
    await frames();
    expect(gl.live()).toHaveLength(10);
    expect(m.webglLease("s0")).toEqual({ leased: true, pinned: false, held: 10, cap: 10 });
    expect(m.webglLease("s11")?.leased).toBe(false);
    m.dispose("s0");
    await frames();
    expect(gl.live()).toHaveLength(10);
    expect(m.webglLease("s10")?.leased).toBe(true);
  });

  it("a borrowed display given back takes the lender's shown state, and its lease with it", async () => {
    const gl = stubWebgl();
    const m = newManager({ createWebgl: gl.create });
    await open(m);
    const [tab, popup] = [slot(), slot()];
    m.attach("s1", tab, { focus: false, visible: false });
    m.attach("s1", popup, { focus: false, borrow: true });
    await frames();
    expect(m.webglLease("s1")?.leased).toBe(true);
    // The tab is shown while the quick view has the display: it gets it back shown.
    m.setVisible("s1", tab, true);
    m.detach("s1", popup);
    await frames();
    expect(m.webglLease("s1")?.leased).toBe(true);

    // Hidden while lent out: it gets it back hidden, and the lease goes.
    m.attach("s1", popup, { focus: false, borrow: true });
    m.setVisible("s1", tab, false);
    m.detach("s1", popup);
    await vi.advanceTimersByTimeAsync(800);
    expect(m.holds("s1", tab)).toBe(true);
    expect(m.webglLease("s1")?.leased).toBe(false);
  });

  it("swap_is_geometry_neutral", async () => {
    const gl = stubWebgl();
    const m = newManager({ createWebgl: gl.create });
    await open(m);
    for (let i = 0; i < 80; i++) fake.server.produce("s1", `line ${i}\r\n`);
    const target = slot();
    m.attach("s1", target, { focus: true });
    await dumped(m, "s1");
    await frames();
    expect(gl.live()).toHaveLength(1);
    const term = m.terminal("s1")!;
    // Smooth scrolling animates on the wall clock; jump instead.
    term.options.smoothScrollDuration = 0;
    term.scrollLines(-5);
    term.select(0, term.buffer.active.viewportY + 1, 6);
    const before = {
      viewportY: term.buffer.active.viewportY,
      selection: term.getSelectionPosition(),
      focus: document.activeElement,
    };
    const spies = [
      vi.spyOn(term, "resize"),
      vi.spyOn(term, "reset"),
      vi.spyOn(term, "write"),
      vi.spyOn(m.fitAddon("s1")!, "fit"),
    ];
    const state = () => ({
      viewportY: term.buffer.active.viewportY,
      selection: term.getSelectionPosition(),
      focus: document.activeElement,
    });

    // WebGL → DOM (context lost), then DOM → WebGL on the next frame.
    gl.live()[0].loss!();
    expect(gl.live()).toHaveLength(0);
    expect(state()).toEqual(before);
    await frames();
    expect(gl.live()).toHaveLength(1);
    expect(state()).toEqual(before);
    // WebGL → DOM (released on hide), then DOM → WebGL on show.
    m.setVisible("s1", target, false);
    await vi.advanceTimersByTimeAsync(800);
    expect(gl.live()).toHaveLength(0);
    m.setVisible("s1", target, true);
    await frames();
    expect(gl.live()).toHaveLength(1);
    expect(state()).toEqual(before);

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(transport.resizePty).not.toHaveBeenCalled();
  });

  describe("context_loss_keeps_buffer", () => {
    /** codex-tui fed to a point where its alt screen is up. */
    async function midStream() {
      const records = loadPtylog("codex-tui");
      const steps = paneSteps(records);
      const cut = Math.floor(steps.length / 2);
      const fed = steps.slice(0, cut);
      const gl = stubWebgl();
      const m = newManager({ createWebgl: gl.create });
      await open(m);
      m.attach("s1", slot(), { focus: true });
      for (const step of fed) {
        if (step.kind === "output") fake.server.produce("s1", step.data);
        else m.requestResize("s1", step.cols, step.rows);
      }
      await dumped(m, "s1");
      await frames();
      // Switching clocks drops pending fake timers: let the host's emulator finish first.
      await until(fake.server.emulator("s1"));
      const reference = await headlessFromReal(records.slice(0, cut));
      return { m, gl, reference };
    }

    it("falls back to DOM with the same buffer and the same display", async () => {
      const { m, gl, reference } = await midStream();
      expect(reference.alt, "the cut is inside the alt screen").toBeTruthy();
      const before = await dumped(m, "s1");
      gl.live()[0].loss!();
      expect(m.webglLease("s1")?.leased).toBe(false);
      const after = await dumped(m, "s1");
      expect(bufferOf(after)).toEqual(reference);
      expect(after.created).toBe(before.created);
      expect(after.instanceId).toBe(before.instanceId);
    });

    describe("teeth", () => {
      it("a rebuild on context loss changes `created`", async () => {
        const { m, gl } = await midStream();
        const before = await dumped(m, "s1");
        gl.live()[0].loss!();
        // The fault: dispose and re-create the display instead of falling back.
        await until(m.ensure("s1", { ...OPTS, life: 1 }));
        const after = await dumped(m, "s1");
        expect(after.created).not.toBe(before.created);
      });
    });
  });

  describe("the webview's renderer gate", () => {
    function gate(linux: boolean, override: "dom" | "webgl" | null = null) {
      return createTerminalRendererGate({
        override: () => override,
        linux: () => linux,
        probe: async () => "ok",
        log: () => {},
      });
    }

    it("macOS: shown displays take WebGL as before", async () => {
      const gl = stubWebgl();
      const m = newManager({ createWebgl: gl.create, rendererGate: gate(false) });
      await open(m);
      m.attach("s1", slot(), { focus: false });
      await frames();
      expect(gl.live()).toHaveLength(1);
      expect(m.webglLease("s1")?.leased).toBe(true);
      expect(m.chooseRenderer()).toEqual({ renderer: "webgl", probe: "skipped" });
    });

    it("Linux: no display ever creates a WebGL addon", async () => {
      const gl = stubWebgl();
      const m = newManager({ createWebgl: gl.create, rendererGate: gate(true) });
      for (let i = 0; i < 3; i++) {
        await open(m, `s${i}`);
        m.attach(`s${i}`, slot(), { focus: true });
      }
      await frames();
      expect(gl.addons).toHaveLength(0);
      expect(m.webglLease("s0")).toMatchObject({ leased: false, pinned: false, held: 0 });
      expect(m.chooseRenderer()?.renderer).toBe("dom");
    });

    it("Linux with CODESENSE_TERMINAL_RENDERER=webgl: displays take WebGL", async () => {
      const gl = stubWebgl();
      const m = newManager({ createWebgl: gl.create, rendererGate: gate(true, "webgl") });
      await open(m);
      m.attach("s1", slot(), { focus: false });
      await frames();
      expect(m.webglLease("s1")?.leased).toBe(true);
    });

    it("Linux: the written text is in the pane's DOM rows, and no WebGL addon replaces them", async () => {
      installFakeCanvasContexts();
      try {
        const created = vi.fn(() => new WebglAddon());
        const m = newManager({ createWebgl: created, rendererGate: gate(true) });
        await open(m);
        const target = slot();
        m.attach("s1", target, { focus: false });
        fake.server.produce("s1", "visible on linux\r\n");
        await dumped(m, "s1");
        await frames();
        expect(created).not.toHaveBeenCalled();
        expect(target.querySelector(".xterm-rows")?.textContent).toContain("visible on linux");
      } finally {
        restoreCanvasContexts();
      }
    });

    describe("the app's renderer deps", () => {
      function deps(platform: string, override: unknown = null) {
        const log = vi.fn();
        return { log, ...appRendererDeps({ platform, override: () => override, log }) };
      }
      /** The addon's own record of whether it preserves its drawing buffer. */
      const preserves = (addon: WebglAddon) =>
        (addon as unknown as { _preserveDrawingBuffer?: boolean })._preserveDrawingBuffer;

      it("Linux: the addon preserves its drawing buffer, and DOM is the renderer", () => {
        const d = deps("Linux aarch64");
        expect(preserves(d.createWebgl())).toBe(true);
        expect(d.rendererGate.allowsWebgl()).toBe(false);
        expect(d.rendererGate.choice).toMatchObject({ renderer: "dom" });
      });

      it("macOS: the addon's default buffer, WebGL, no probe", () => {
        const d = deps("MacIntel");
        expect(preserves(d.createWebgl())).toBeFalsy();
        expect(d.rendererGate.allowsWebgl()).toBe(true);
        expect(d.log.mock.calls).toEqual([["terminal renderer: webgl (probe: skipped)"]]);
      });

      it.each([
        ["Linux aarch64", "webgl", true],
        ["MacIntel", "dom", false],
        ["Linux aarch64", "canvas", false],
      ] as const)("%s reads the override %s", (platform, override, webgl) => {
        const d = deps(platform, override);
        expect(d.rendererGate.allowsWebgl()).toBe(webgl);
        if (override !== "canvas")
          expect(d.rendererGate.choice).toEqual({ renderer: override, probe: "skipped", override });
      });
    });
  });
});

describe("find state lives with the session", () => {
  it("is kept across panes and cleared with the display", async () => {
    const m = newManager();
    await open(m);
    const state = {
      query: "error",
      caseSensitive: true,
      regex: false,
      wholeWord: false,
      resultIndex: 2,
      resultCount: 5,
    };
    m.setFindState("s1", state);
    expect(m.findState("s1")).toEqual(state);
    m.dispose("s1");
    expect(m.findState("s1")).toBeNull();
  });
});

describe("buildTerminalOptions", () => {
  it("carries the native-feel defaults", () => {
    const opts = buildTerminalOptions({ fontSizePx: 16, scrollback: 5_000 });
    expect(opts).toMatchObject({
      fontSize: 16,
      scrollback: 5_000,
      cursorStyle: "block",
      cursorInactiveStyle: "outline",
      cursorBlink: false,
      scrollSensitivity: TERMINAL_SCROLL_SENSITIVITY,
      smoothScrollDuration: TERMINAL_SMOOTH_SCROLL_DURATION_MS,
      drawBoldTextInBrightColors: false,
      fontWeight: "normal",
      fontWeightBold: "bold",
      macOptionIsMeta: DEFAULT_MAC_OPTION_IS_META,
      allowProposedApi: true,
      theme: TERMINAL_THEME,
    });
    expect(opts.fontFamily).toContain(TERMINAL_FONT_FAMILY);
    expect(
      buildTerminalOptions({ fontSizePx: 14, scrollback: 1, macOptionIsMeta: false }),
    ).toMatchObject({ macOptionIsMeta: false });
    const theme = { background: "#123456" };
    expect(
      buildTerminalOptions({
        fontSizePx: 14,
        scrollback: 1,
        themeConfig: { theme, chromeBg: "#000" },
      }).theme,
    ).toBe(theme);
  });

  it("the display is built with the session's history length, from its snapshot", async () => {
    const m = newManager();
    fake.server.open("s1", { scrollback: 1234 });
    await until(m.ensure("s1", OPTS));
    expect(m.terminal("s1")!.options.scrollback).toBe(1234);
  });
});

describe("scrollbackLines", () => {
  it("defaults to 5,000, maps Maximum to the ceiling, and sanitizes", () => {
    expect(DEFAULT_SCROLLBACK).toBe(5_000);
    expect(scrollbackLines(undefined)).toBe(5_000);
    expect(scrollbackLines(null)).toBe(5_000);
    expect(scrollbackLines(Number.NaN)).toBe(5_000);
    expect(scrollbackLines(-3)).toBe(5_000);
    expect(scrollbackLines(0)).toBe(MAX_SCROLLBACK);
    expect(scrollbackLines(10_000)).toBe(10_000);
    expect(scrollbackLines(1234.7)).toBe(1234);
    expect(scrollbackLines(10_000_000)).toBe(MAX_SCROLLBACK);
  });

  it("the settings presets are unchanged", () => {
    expect(SCROLLBACK_OPTIONS.map((o) => o.value)).toEqual([1000, 5000, 10000, 50000, 0]);
  });
});

describe("loadWebglRenderer", () => {
  function fakeWebgl() {
    let loss: (() => void) | null = null;
    const addon = {
      onContextLoss: vi.fn((cb: () => void) => {
        loss = cb;
        return { dispose: () => {} };
      }),
      dispose: vi.fn(),
    };
    return { addon: addon as unknown as WebglAddon, dispose: addon.dispose, loss: () => loss?.() };
  }

  it("loads after open and falls back to the DOM renderer on any failure or context loss", () => {
    const ok = fakeWebgl();
    const handle = loadWebglRenderer(() => ok.addon, vi.fn());
    expect(handle.active).toBe(true);
    ok.loss();
    expect(ok.dispose).toHaveBeenCalledOnce();
    expect(handle.active).toBe(false);
    handle.dispose();
    expect(ok.dispose).toHaveBeenCalledOnce();

    const failing = fakeWebgl();
    const noContext = loadWebglRenderer(
      () => failing.addon,
      () => {
        throw new Error("no WebGL context");
      },
    );
    expect(noContext.active).toBe(false);
    expect(failing.dispose).toHaveBeenCalledOnce();

    const throwing = loadWebglRenderer(() => {
      throw new Error("no GPU");
    }, vi.fn());
    expect(throwing.active).toBe(false);
  });

  it("is re-entrancy-safe when dispose fires the loss event", () => {
    const w = fakeWebgl();
    w.dispose.mockImplementation(() => w.loss());
    const handle = loadWebglRenderer(() => w.addon, vi.fn());
    expect(() => handle.dispose()).not.toThrow();
    expect(w.dispose).toHaveBeenCalledOnce();
  });
});

it("defers a hidden terminal's palette until it returns to a visible slot", async () => {
  const { resolveTerminalTheme } = await import("@/themes/terminal");
  const m = newManager();
  await open(m);
  const face = slot();
  m.attach("s1", face, { visible: true, focus: false });
  const before = m.terminal("s1")!.options.theme;
  m.setVisible("s1", face, false);
  const next = resolveTerminalTheme("match-app", "nord", "light");
  m.setAppearance("s1", { fontSizePx: 13, themeConfig: next });
  expect(m.terminal("s1")!.options.theme).toBe(before);
  m.setVisible("s1", face, true);
  expect(m.terminal("s1")!.options.theme).toBe(next.theme);
});
