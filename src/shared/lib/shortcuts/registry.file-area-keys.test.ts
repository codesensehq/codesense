// SPDX-License-Identifier: MIT
/**
 * The file area's keys: the Metadata toggle is registered once, on a chord no other action holds,
 * and the expand key (⇧⌘M) stays the one expand binding the area's header button is shown with.
 */
import { describe, expect, it } from "vitest";

import { findConflict, SHORTCUT_ACTIONS } from "./registry";

const METADATA = "viewer.toggle-file-metadata";

describe("the file metadata shortcut", () => {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === METADATA);

  it("is registered once with its chord", () => {
    expect(SHORTCUT_ACTIONS.filter((a) => a.id === METADATA)).toHaveLength(1);
    expect(action?.label).toBe("Toggle File Metadata");
    expect(action?.defaultKeystroke).toBe("CmdOrCtrl+Alt+P");
  });

  it("shares its chord with no other action", () => {
    const holders = SHORTCUT_ACTIONS.filter((a) => a.defaultKeystroke === action?.defaultKeystroke);
    expect(holders.map((a) => a.id)).toEqual([METADATA]);
    expect(findConflict(action!.defaultKeystroke, {}, METADATA)).toBeNull();
  });

  it("leaves expand on its one existing binding", () => {
    const expand = SHORTCUT_ACTIONS.filter((a) => a.defaultKeystroke === "CmdOrCtrl+Shift+M");
    expect(expand.map((a) => a.id)).toEqual(["viewer.toggle-terminal-zoom"]);
  });
});
