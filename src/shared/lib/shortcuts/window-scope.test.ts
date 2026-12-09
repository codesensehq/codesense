// SPDX-License-Identifier: MIT
/** Every built-in names the window it runs in, and the keys that act in a satellite say how,
 *  for the window kinds they name only. */
import { describe, expect, it, vi } from "vitest";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

const landmarks = vi.hoisted(() => ({ focusLandmark: vi.fn() }));
vi.mock("@/shared/tiling/landmarks", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/tiling/landmarks")>()),
  focusLandmark: landmarks.focusLandmark,
}));

import { setShellShown } from "@/shared/windows/shell-shown";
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

  it("is disabled in a shell window on the machine-picker terminal key", () => {
    const run = vi.fn();
    const a = action("viewer.new-terminal-on-machine");
    expect(a.satellite?.({ label: "pane-a", kind: "shell" }, run)).toBe("done");
    expect(run).not.toHaveBeenCalled();
  });

  it("binds no default key to ⌘`, which macOS keeps for window cycling", () => {
    for (const a of SHORTCUT_ACTIONS) {
      expect(a.defaultKeystroke.replace(/\s/g, ""), a.id).not.toMatch(/^(CmdOrCtrl|Cmd)\+`$/);
    }
  });
});

/** The keys a shell window runs in itself. */
const SHELL_LOCAL = [
  "viewer.toggle-agent-inbox",
  "viewer.new-terminal-tab",
  "viewer.find-in-terminal",
  "viewer.clear-terminal",
  "viewer.cycle-terminal-tab-next",
  "viewer.cycle-terminal-tab-prev",
  "viewer.split-terminal",
  "viewer.reopen-closed-tab",
  "viewer.rename-terminal-tab",
  "viewer.toggle-terminal-zoom",
  "viewer.focus-landmark-next",
  "viewer.focus-landmark-prev",
  ...["left", "right", "up", "down"].flatMap((d) => [
    `viewer.focus-pane-${d}`,
    `viewer.move-tab-${d}`,
  ]),
  ...Array.from({ length: 9 }, (_, i) => `viewer.jump-workspace-${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `viewer.jump-terminal-tab-${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `viewer.switch-group-${i + 1}`),
];

describe("a shell window's keys", () => {
  it("runs each local key in the window and never forwards it", () => {
    for (const id of SHELL_LOCAL) {
      const a = action(id);
      expect(a.windowScope, id).toBe("focused");
      const own = vi.spyOn(a, "run").mockImplementation(() => {});
      // `satelliteVerdict` hands the runner the action's own `run`.
      expect(satelliteVerdict(a, { label: "pane-b", kind: "shell" }), id).toBe("done");
      own.mockRestore();
    }
  });

  it("disables the key that needs a window kind that is not wired (no-op, not a forward)", () => {
    const run = vi.fn();
    const a = action("viewer.new-terminal-on-machine");
    expect(a.satellite?.({ label: "pane-b", kind: "shell" }, run)).toBe("done");
    expect(run).not.toHaveBeenCalled();
  });

  it("steps its own tile's tabs on ⌘[ and ⌘] with focus in a tile, and forwards Back otherwise", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const tile = document.createElement("div");
    tile.setAttribute("data-tile-body", "doc:a");
    const input = tile.appendChild(document.createElement("input"));
    document.body.append(tile);
    for (const id of ["nav.context-back", "nav.context-forward"]) {
      const run = vi.fn();
      const a = action(id);
      (document.activeElement as HTMLElement | null)?.blur();
      expect(a.satellite?.({ label: "pane-b", kind: "shell" }, run), id).toBe("forward");
      input.focus();
      expect(a.satellite?.({ label: "pane-b", kind: "shell" }, run), id).toBe("done");
      expect(run, id).toHaveBeenCalledOnce();
      expect(a.satellite?.({ label: "pane-b", kind: "tab" }, run), id).toBe("forward");
    }
    tile.remove();
    vi.restoreAllMocks();
  });

  it("ends the shown workspace with the action's own run, and a group toasts and ends nothing", () => {
    const run = vi.fn();
    const end = action("viewer.hard-close-workspace");
    setShellShown("home");
    expect(end.satellite?.({ label: "pane-b", kind: "shell" }, run)).toBe("done");
    expect(run).toHaveBeenCalledOnce();
    setShellShown("group");
    expect(end.satellite?.({ label: "pane-b", kind: "shell" }, run)).toBe("done");
    expect(run).toHaveBeenCalledOnce();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("A group has no sessions to end");
    setShellShown(null);
  });

  it("forwards the three keys that act on main", () => {
    for (const id of ["settings.open", "nav.open-machines", "nav.open-source-repos"]) {
      expect(satelliteVerdict(action(id), { label: "pane-b", kind: "shell" }), id).toBe("forward");
    }
  });

  it("forwards a tile key from a tab or empty satellite, as before", () => {
    for (const id of SHELL_LOCAL.filter(
      (i) => !i.startsWith("viewer.focus-landmark") && !action(i).available,
    )) {
      for (const kind of ["tab", "empty"]) {
        expect(satelliteVerdict(action(id), { label: "pane-b", kind }), `${id} ${kind}`).toBe(
          "forward",
        );
      }
    }
  });
});

describe("a satellite runner", () => {
  it("forwards the six keys from a tab and an empty satellite", () => {
    for (const id of FOCUSED_WITH_RUNNER) {
      for (const kind of ["tab", "empty"]) {
        expect(
          action(id).satellite?.({ label: "pane-a", kind }, () => {}),
          `${id} ${kind}`,
        ).toBe("forward");
      }
    }
  });

  it("does nothing for a window kind it does not name", () => {
    for (const id of FOCUSED_WITH_RUNNER) {
      expect(
        action(id).satellite?.({ label: "pane-a", kind: "seeded-kind" }, () => {}),
        id,
      ).toBe("done");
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
      expect(
        action(id).satellite?.({ label: "pane-a", kind: "tab" }, () => {}),
        id,
      ).toBe("done");
      expect(landmarks.focusLandmark).toHaveBeenCalledExactlyOnceWith(step);
    }
  });
});
