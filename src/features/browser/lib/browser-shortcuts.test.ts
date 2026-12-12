// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const passed = vi.hoisted(() => ({ handler: null as null | ((e: { payload: unknown }) => void) }));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: async (_e: string, _s: string, h: (e: { payload: unknown }) => void) => {
    passed.handler = h;
    return () => {};
  },
}));

import { listenToBrowserShortcuts, onBrowserShortcut } from "./browser-shortcuts";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("what a Browser tab's page passes up", () => {
  it("replays the app's chord in the window, where its shortcuts hear it (no beep, no page)", () => {
    listenToBrowserShortcuts();
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    const chord = {
      key: "ArrowLeft",
      code: "ArrowLeft",
      metaKey: true,
      altKey: true,
      ctrlKey: false,
      shiftKey: false,
    };
    passed.handler!({ payload: { key: "browser:t1", action: "keys", chord } });
    document.removeEventListener("keydown", heard);
    const e = heard.mock.calls[0]![0] as KeyboardEvent;
    expect([e.key, e.code, e.metaKey, e.altKey, e.ctrlKey, e.shiftKey]).toEqual([
      "ArrowLeft",
      "ArrowLeft",
      true,
      true,
      false,
      false,
    ]);
  });

  it("a press on the page is a primary press on its tile's stage, so the tile takes focus", () => {
    listenToBrowserShortcuts();
    document.body.innerHTML = `<div data-tile-frame="c1"><div data-browser-tile="browser:t1"><div data-browser-stage=""></div></div></div>`;
    const presses: Event[] = [];
    const onPress = (e: Event) => presses.push(e);
    document.addEventListener("pointerdown", onPress, true);
    passed.handler!({ payload: { key: "browser:t1", action: "pressed" } });
    passed.handler!({ payload: { key: "browser:elsewhere", action: "pressed" } });
    document.removeEventListener("pointerdown", onPress, true);
    expect(presses).toHaveLength(1);
    expect((presses[0]!.target as HTMLElement).hasAttribute("data-browser-stage")).toBe(true);
    expect((presses[0] as MouseEvent).button).toBe(0);
  });

  it("⌘Y and ⌘L still go to their own tab", () => {
    listenToBrowserShortcuts();
    const mine = vi.fn();
    const stop = onBrowserShortcut("browser:t1", mine);
    passed.handler!({ payload: { key: "browser:t1", action: "history" } });
    stop();
    expect(mine).toHaveBeenCalledWith("history");
  });
});
