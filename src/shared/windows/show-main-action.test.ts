// SPDX-License-Identifier: MIT
/** View → Show Main Window runs in the focused window, a satellite included, and asks Rust to
 *  show the app and `main`. It has no default chord. */
import { describe, expect, it, vi } from "vitest";

const invoked = vi.hoisted(() => [] as string[]);

vi.mock("@/tauri/commands", () => ({
  windowShowMain: async () => {
    invoked.push("window_show_main");
  },
}));

import { SHOW_MAIN_ACTION } from "./show-main-action";

describe("SHOW_MAIN_ACTION", () => {
  it("is a focused, unbound View item", () => {
    expect(SHOW_MAIN_ACTION).toMatchObject({
      id: "window.show-main",
      label: "Show Main Window",
      menuPath: ["View", "Show Main Window"],
      defaultKeystroke: "",
      scope: "global",
      windowScope: "focused",
    });
  });

  it("asks Rust to show main", async () => {
    SHOW_MAIN_ACTION.run();
    await vi.waitFor(() => expect(invoked).toEqual(["window_show_main"]));
  });
});
