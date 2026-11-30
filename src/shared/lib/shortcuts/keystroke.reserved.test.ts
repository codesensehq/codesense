// SPDX-License-Identifier: MIT
/** macOS cycles a key window's app windows with ⌘` (and back with ⌘⇧`), so no binding may take
 *  either there. Elsewhere the chord is free. */
import { afterEach, describe, expect, it } from "vitest";

import { isReservedKeystroke, keystrokeFromEvent } from "./keystroke";

const originalPlatform = navigator.platform;

function setPlatform(value: string): void {
  Object.defineProperty(navigator, "platform", { value, configurable: true, writable: true });
}

afterEach(() => setPlatform(originalPlatform));

describe("isReservedKeystroke: ⌘`", () => {
  it.each(["CmdOrCtrl+`", "CmdOrCtrl+Shift+`", "CmdOrCtrl+Shift+~", "CmdOrCtrl+Backquote"])(
    "refuses %s on macOS",
    (str) => {
      setPlatform("MacIntel");
      expect(isReservedKeystroke(str)?.message).toBe("macOS reserves ⌘` for cycling windows");
    },
  );

  it("refuses ⌘⇧` as the recorder writes it", () => {
    setPlatform("MacIntel");
    const recorded = keystrokeFromEvent(
      new KeyboardEvent("keydown", { key: "~", code: "Backquote", metaKey: true, shiftKey: true }),
    );
    expect(recorded).not.toBeNull();
    expect(isReservedKeystroke(recorded!)?.message).toMatch(/cycling windows/);
  });

  it.each(["CmdOrCtrl+`", "CmdOrCtrl+Shift+`"])("leaves %s free off macOS", (str) => {
    setPlatform("Win32");
    expect(isReservedKeystroke(str)).toBeNull();
  });

  it.each(["CmdOrCtrl+Alt+`", "`", "Shift+`"])("leaves %s free on macOS", (str) => {
    setPlatform("MacIntel");
    expect(isReservedKeystroke(str)).toBeNull();
  });
});
