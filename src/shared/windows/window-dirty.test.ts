// SPDX-License-Identifier: MIT
/** `windowDirty`: a shell window is dirty when a file tile it holds has an unsaved edit. */
import { afterEach, describe, expect, it } from "vitest";

import { resetTileDirtyForTests, setTileFileDirty } from "@/features/viewer/lib/tile-dirty-guard";
import type { ItemKey } from "@/shared/windows/item-key";

import { windowDirty } from "./window-dirty";

const FILE = "doc:acme:docs/a.md";
const tile = (id: string): ItemKey => ({ kind: "tile", team: "acme:docs", id });

afterEach(() => resetTileDirtyForTests());

describe("windowDirty", () => {
  it("is clean with no unsaved tile", () => {
    expect(windowDirty([tile(FILE), tile("term-1")])).toBe(false);
  });

  it("is dirty while a file tile it holds has an unsaved edit", () => {
    setTileFileDirty(FILE, true);
    expect(windowDirty([tile("term-1"), tile(FILE)])).toBe(true);
  });

  it("ignores an unsaved tile the window does not hold", () => {
    setTileFileDirty("doc:acme:docs/other.md", true);
    expect(windowDirty([tile(FILE)])).toBe(false);
  });
});
