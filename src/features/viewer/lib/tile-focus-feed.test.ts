// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useTileFocus } from "@/shared/stores/tile-focus";

import { feedTileFocus } from "./tile-focus-feed";

vi.mock("@/shared/lib/warm-scopes/hidden-team", () => ({ isInHiddenTeam: () => false }));

/** Two tiles in a host mount, each holding a frame, the way the host draws frame-bodied tiles. */
function mountTiles() {
  document.body.innerHTML = `
    <div data-tile-host-mount="">
      <div data-tile-frame="dashboard:team:o:t/inbox"><iframe id="dash"></iframe></div>
      <div data-tile-frame="app:o/gmail/tiles/inbox.html"><iframe id="app"></iframe></div>
    </div>
    <iframe id="outside"></iframe>`;
  // The test DOM loads no frame, so each one gets a stand-in for its window.
  const windows = new Map<string, Window>();
  for (const frame of document.querySelectorAll("iframe")) {
    const win = { name: frame.id } as unknown as Window;
    Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
    windows.set(frame.id, win);
  }
  return (id: string) => windows.get(id)!;
}

const focusOf = (scope: string) => useTileFocus.getState().byTeam?.[scope]?.focused ?? null;

describe("feedTileFocus: a press or focus inside a tile's frame", () => {
  let stop: () => void;
  beforeEach(() => {
    useTileFocus.setState({ byTeam: {} } as never);
    stop = feedTileFocus("o/t" as never);
  });
  afterEach(() => {
    stop();
    document.body.innerHTML = "";
  });

  it("focuses the tile holding the frame that posted it, for any frame-bodied tile", () => {
    const win = mountTiles();
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "codesense:frame-focus" }, source: win("app") }),
    );
    expect(focusOf("o/t")).toBe("app:o/gmail/tiles/inbox.html");
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "codesense:frame-focus" }, source: win("dash") }),
    );
    expect(focusOf("o/t")).toBe("dashboard:team:o:t/inbox");
  });

  it("a press inside a frame focuses its tile too, on its own message type", () => {
    const win = mountTiles();
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "codesense:frame-press" }, source: win("app") }),
    );
    expect(focusOf("o/t")).toBe("app:o/gmail/tiles/inbox.html");
  });

  it("ignores other messages, and frames outside the tiles", () => {
    const win = mountTiles();
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "codesense:frame-focus" }, source: win("dash") }),
    );
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "codesense:shortcut" }, source: win("app") }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "codesense:frame-focus" },
        source: win("outside"),
      }),
    );
    expect(focusOf("o/t")).toBe("dashboard:team:o:t/inbox");
  });
});
