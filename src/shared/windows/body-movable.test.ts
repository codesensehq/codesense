// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { createMovableReporter } from "./body-movable";

/** A reporter over a body whose state the test sets. */
function reporter() {
  const state = {
    visible: new Set<string>(),
    dirty: new Set<string>(),
    mounted: new Set<string>(),
  };
  const sent: string[] = [];
  const r = createMovableReporter({
    movable: (tile) =>
      !state.mounted.has(tile) || (!state.visible.has(tile) && !state.dirty.has(tile)),
    send: (tile) => sent.push(tile),
  });
  return { r, state, sent };
}

describe("window_body_movable", () => {
  it("is sent once on entry to the claimed set for a body in a background tab", () => {
    const { r, state, sent } = reporter();
    state.mounted.add("a");
    r.claimed(["a"]);
    r.changed("a");
    expect(sent).toEqual(["a"]);
  });

  it("is sent only for a claimed tile", () => {
    const { r, sent } = reporter();
    r.changed("a");
    expect(sent).toEqual([]);
  });

  it("is not sent on entry while the body is visible or dirty, then once on each edge", () => {
    const { r, state, sent } = reporter();
    state.mounted.add("a");
    state.visible.add("a");
    state.mounted.add("b");
    state.dirty.add("b");
    r.claimed(["a", "b"]);
    expect(sent).toEqual([]);
    state.visible.delete("a");
    r.changed("a");
    r.changed("a");
    state.dirty.delete("b");
    r.changed("b");
    expect(sent).toEqual(["a", "b"]);
    state.visible.add("a");
    r.changed("a");
    state.visible.delete("a");
    r.changed("a");
    expect(sent).toEqual(["a", "b", "a"]);
  });

  it("a save of a visible body sends nothing", () => {
    const { r, state, sent } = reporter();
    state.mounted.add("a");
    state.visible.add("a");
    state.dirty.add("a");
    r.claimed(["a"]);
    state.dirty.delete("a");
    r.changed("a");
    expect(sent).toEqual([]);
  });

  it("a tile that leaves and re-enters the set reports again", () => {
    const { r, sent } = reporter();
    r.claimed(["a"]);
    r.claimed([]);
    r.claimed(["a"]);
    expect(sent).toEqual(["a", "a"]);
  });
});
