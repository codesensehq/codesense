// SPDX-License-Identifier: MIT
/** Every built-in names the window it runs in, and the keys that act in a satellite say how,
 *  for the window kinds they name only. */
import { describe, expect, it, vi } from "vitest";

const landmarks = vi.hoisted(() => ({ focusLandmark: vi.fn() }));
vi.mock("@/shared/tiling/landmarks", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/tiling/landmarks")>()),
  focusLandmark: landmarks.focusLandmark,
}));

import { satelliteVerdict } from "@/shared/windows/menu-listener";
import { SHORTCUT_ACTIONS, type ShortcutAction } from "./registry";

/** The ids among `actions` that leave `windowScope` unset. */
function unscoped(actions: readonly ShortcutAction[]): string[] {
  return actions.filter((a) => a.windowScope === undefined).map((a) => a.id);
}

const action = (id: string): ShortcutAction => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`${id} not registered`);
  return found;
};

/** The keys this story runs in a satellite; a lane adding its own keeps these in. */
const FOCUSED_WITH_RUNNER = [
  "viewer.toggle-agent-inbox",
  "viewer.new-terminal-tab",
  "viewer.find-in-terminal",
  "viewer.clear-terminal",
  "viewer.close-workspace",
  "viewer.hard-close-workspace",
];

describe("window scope", () => {
  it("is explicit on every built-in", () => {
    expect(unscoped(SHORTCUT_ACTIONS)).toEqual([]);
  });

  it("flags a built-in seeded without one", () => {
    const seeded = { id: "test.unscoped", run: () => {} } as ShortcutAction;
    expect(unscoped([...SHORTCUT_ACTIONS, seeded])).toEqual(["test.unscoped"]);
  });

  it("is focused, with a runner, on the keys that act in a satellite", () => {
    const focused = SHORTCUT_ACTIONS.filter((a) => a.windowScope === "focused" && a.satellite);
    const ids = focused.map((a) => a.id);
    for (const id of FOCUSED_WITH_RUNNER) expect(ids, id).toContain(id);
  });

  it("is main on the machine-picker terminal key", () => {
    expect(action("viewer.new-terminal-on-machine").windowScope).toBe("main");
  });

  it("binds no default key to ⌘`, which macOS keeps for window cycling", () => {
    for (const a of SHORTCUT_ACTIONS) {
      expect(a.defaultKeystroke.replace(/\s/g, ""), a.id).not.toMatch(/^(CmdOrCtrl|Cmd)\+`$/);
    }
  });
});

describe("a satellite runner", () => {
  it("forwards the six keys from a tab and an empty satellite", () => {
    for (const id of FOCUSED_WITH_RUNNER) {
      for (const kind of ["tab", "empty"]) {
        expect(action(id).satellite?.({ label: "pane-a", kind }), `${id} ${kind}`).toBe("forward");
      }
    }
  });

  it("does nothing for a window kind it does not name", () => {
    for (const id of FOCUSED_WITH_RUNNER) {
      expect(action(id).satellite?.({ label: "pane-a", kind: "seeded-kind" }), id).toBe("done");
    }
  });

  it("is absent on a focused key a lane left unset, which then forwards", () => {
    const seeded = { id: "test.focused", windowScope: "focused", run: () => {} } as ShortcutAction;
    expect(satelliteVerdict(seeded, { label: "pane-a", kind: "tab" })).toBe("forward");
  });

  it("walks the satellite's own regions on F6 and ⇧F6, never main's", () => {
    for (const [id, step] of [
      ["viewer.focus-landmark-next", 1],
      ["viewer.focus-landmark-prev", -1],
    ] as const) {
      landmarks.focusLandmark.mockClear();
      expect(action(id).satellite?.({ label: "pane-a", kind: "tab" }), id).toBe("done");
      expect(landmarks.focusLandmark).toHaveBeenCalledExactlyOnceWith(step);
    }
  });
});
