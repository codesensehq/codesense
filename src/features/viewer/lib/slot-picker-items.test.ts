// SPDX-License-Identifier: MIT
/**
 * An area's picker rows: every workspace the strip lists, in the strip's slot order, named as the
 * strip names it, with no ⌘n key. The shown workspace is marked "here", one another area shows
 * says which. A typed filter narrows by name. There is no Saved group, no Empty row and no row for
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
  it("lists the strip's workspaces in slot order, the shown one here, with no keys", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:418", "generic:/scratch/notes"],
      labels,
      shownId: "story:418",
      query: "",
    });
    expect(rows).toEqual([
      { id: "story:431", label: "431", here: false, elsewhere: null },
      { id: "story:418", label: "418", here: true, elsewhere: null },
      { id: "generic:/scratch/notes", label: "notes", here: false, elsewhere: null },
    ]);
  });

  it("lists named workspaces, Foreman's included, like any other", () => {
    const rows = slotPickerItems({
      slots: ["named:foreman", "named:bug-hunt"],
      labels,
      shownId: "named:foreman",
      query: "",
    });
    expect(rows.map((r) => [r.label, r.here])).toEqual([
      ["Foreman", true],
      ["Bug hunt", false],
    ]);
  });

  it("skips an empty slot", () => {
    const rows = slotPickerItems({
      slots: ["story:431", null, "story:418"],
      labels,
      shownId: null,
      query: "",
    });
    expect(rows.map((r) => r.id)).toEqual(["story:431", "story:418"]);
  });

  it("filters by name, ignoring case and surrounding spaces", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "named:bug-hunt", "generic:/scratch/notes"],
      labels,
      shownId: "story:431",
      query: "  BUG ",
    });
    expect(rows.map((r) => r.id)).toEqual(["named:bug-hunt"]);
  });

  it("lists a slot whose label isn't read yet by nothing", () => {
    const rows = slotPickerItems({
      slots: ["story:431", "story:999"],
      labels,
      shownId: null,
      query: "",
    });
    expect(rows.map((r) => r.id)).toEqual(["story:431"]);
  });

  it("is empty with nothing open: no Empty row, no Saved group, no other window", () => {
    expect(slotPickerItems({ slots: [], labels, shownId: null, query: "" })).toEqual([]);
  });

  it.each(["Bottom", "Right"])(
    "says %s shows a workspace, and neither it nor the shown one is pickable",
    (area) => {
      const rows = slotPickerItems({
        slots: ["story:431", "story:418", "generic:/scratch/notes"],
        labels,
        shownId: "story:431",
        elsewhere: new Map([["story:418", area]]),
        query: "",
      });
      expect(rows.map((r) => [r.label, r.here, r.elsewhere, isPickable(r)])).toEqual([
        ["431", true, null, false],
        ["418", false, `In ${area}`, false],
        ["notes", false, null, true],
      ]);
    },
  );
});
