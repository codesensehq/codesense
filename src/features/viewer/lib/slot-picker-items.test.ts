// SPDX-License-Identifier: MIT
/**
 * A slot's picker rows (the bottom's and the right's): every workspace the strip lists, in the strip's slot order, named
 * as the strip names it, with the strip's ⌘n slot where it has one. The shown workspace is marked
 * "here". A typed filter narrows by name. There is no Saved group, no Empty row and no row for
 * another window.
 */
import { describe, expect, it } from "vitest";

import { isPickable, slotPickerItems } from "./slot-picker-items";

const labels = new Map([
  ["story:431", "431"],
  ["story:418", "418"],
  ["named:foreman", "Foreman"],
  ["named:bug-hunt", "Bug hunt"],
  ["generic:/scratch/notes", "notes"],
]);

describe("slotPickerItems", () => {
  it("lists the strip's workspaces in slot order, each with its slot, the shown one here", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:418", "generic:/scratch/notes"],
      labels,
      shownId: "story:418",
      numbered: 9,
      query: "",
    });
    expect(rows).toEqual([
      { id: "story:431", label: "431", slot: 1, here: false, elsewhere: null },
      { id: "story:418", label: "418", slot: 2, here: true, elsewhere: null },
      { id: "generic:/scratch/notes", label: "notes", slot: 3, here: false, elsewhere: null },
    ]);
  });

  it("lists named workspaces, Foreman's included, like any other", () => {
    const rows = slotPickerItems({
      slots: ["named:foreman", "named:bug-hunt"],
      labels,
      shownId: "named:foreman",
      numbered: 9,
      query: "",
    });
    expect(rows.map((r) => [r.label, r.here])).toEqual([
      ["Foreman", true],
      ["Bug hunt", false],
    ]);
  });

  it("skips an empty slot and keeps the numbers of the slots after it", () => {
    const rows = slotPickerItems({
      slots: ["story:431", null, "story:418"],
      labels,
      shownId: null,
      numbered: 9,
      query: "",
    });
    expect(rows.map((r) => [r.id, r.slot])).toEqual([
      ["story:431", 1],
      ["story:418", 3],
    ]);
  });

  it("gives a workspace folded past the numbered slots no slot", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:418", "generic:/scratch/notes"],
      labels,
      shownId: null,
      numbered: 2,
      query: "",
    });
    expect(rows.map((r) => r.slot)).toEqual([1, 2, null]);
  });

  it("filters by name, ignoring case and surrounding spaces", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "named:bug-hunt", "generic:/scratch/notes"],
      labels,
      shownId: "story:431",
      numbered: 9,
      query: "  BUG ",
    });
    expect(rows.map((r) => r.id)).toEqual(["named:bug-hunt"]);
  });

  it("lists a slot whose label isn't read yet by nothing", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:999"],
      labels,
      shownId: null,
      numbered: 9,
      query: "",
    });
    expect(rows.map((r) => r.id)).toEqual(["story:431"]);
  });

  it("is empty with nothing open: no Empty row, no Saved group, no other window", () => {
    expect(slotPickerItems({ slots: [], labels, shownId: null, numbered: 9, query: "" })).toEqual(
      [],
    );
  });

  it("says where the other slot's workspace shows, and neither it nor the shown one is pickable", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:418", "generic:/scratch/notes"],
      labels,
      shownId: "story:431",
      other: { id: "story:418", name: "Right" },
      numbered: 9,
      query: "",
    });
    expect(rows.map((r) => [r.label, r.here, r.elsewhere, isPickable(r)])).toEqual([
      ["431", true, null, false],
      ["418", false, "In Right", false],
      ["notes", false, null, true],
    ]);
  });

  it("gives no row a slot when the picker shows no keys (the right slot's)", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:418"],
      labels,
      shownId: null,
      other: { id: "story:431", name: "Bottom" },
      numbered: 0,
      query: "",
    });
    expect(rows.map((r) => [r.slot, r.elsewhere])).toEqual([
      [null, "In Bottom"],
      [null, null],
    ]);
  });
});
