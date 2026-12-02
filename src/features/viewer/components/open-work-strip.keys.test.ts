// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { formatKeystroke, parseKeystroke } from "@/shared/lib/shortcuts/keystroke";
import { findConflict, resolveBindings } from "@/shared/lib/shortcuts/registry";

/** The chords the tile keys add to the registry: the placement keys (tab moves, reorder, F6, the
 *  ⌥⌘1…9 moves) and the layout keys (swap, fill, even out, close tile, layout undo). */
const PLACEMENT_KEYS = [
  ...["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((a) => `CmdOrCtrl+Alt+Shift+${a}`),
  "CmdOrCtrl+Alt+Shift+,",
  "CmdOrCtrl+Alt+Shift+.",
  "F6",
  "Shift+F6",
  ...Array.from({ length: 9 }, (_, i) => `CmdOrCtrl+Alt+${i + 1}`),
];
const LAYOUT_KEYS = [
  ...["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((a) => `Ctrl+CmdOrCtrl+Alt+${a}`),
  ...["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((a) => `Ctrl+CmdOrCtrl+Shift+${a}`),
  "CmdOrCtrl+Shift+M",
  "CmdOrCtrl+Alt+=",
  "CmdOrCtrl+Alt+Shift+W",
  "CmdOrCtrl+Alt+Z",
  "CmdOrCtrl+Alt+Shift+Z",
];

const canonical = (chord: string) => formatKeystroke(parseKeystroke(chord));

describe("the strip's ⌘1…9", () => {
  const jumps = Array.from({ length: 9 }, (_, i) => `viewer.jump-workspace-${i + 1}`);
  const bindings = resolveBindings({});

  it("are the registry's nine jump actions, on ⌘1…9", () => {
    expect(jumps.map((id) => bindings.get(id)?.keystroke)).toEqual(
      Array.from({ length: 9 }, (_, i) => canonical(`CmdOrCtrl+${i + 1}`)),
    );
  });

  it("collide with no other action in the registry", () => {
    for (const id of jumps) {
      expect(findConflict(bindings.get(id)!.keystroke, {}, id), id).toBeNull();
    }
  });

  it("collide with none of the tile keys, landed or not", () => {
    const ours = new Set(jumps.map((id) => bindings.get(id)!.keystroke));
    for (const chord of [...PLACEMENT_KEYS, ...LAYOUT_KEYS]) {
      expect(ours.has(canonical(chord)), chord).toBe(false);
    }
  });
});
