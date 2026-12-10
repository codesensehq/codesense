// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GESTURE_IDS,
  gestureTableProblems,
  isLayoutCause,
  SYSTEM_SAVES,
  type GestureRow,
} from "./gestures";

const table: GestureRow[] = JSON.parse(readFileSync("tests/fixtures/tile-gestures.json", "utf8"));
const refusals: Record<string, { text: unknown; fix: unknown }> = JSON.parse(
  readFileSync("src/shared/tiling/verb-refusals.json", "utf8"),
);

/** The least rows each gesture slug has, so a dropped row fails. */
const MIN_ROWS: Record<string, number> = {
  "agent-tile": 4,
  "docs-tile": 2,
  "story-workspace": 5,
  "cli-group": 8,
  "named-groups": 4,
  "other-window": 3,
  "pin-dashboard": 1,
  "agent-arrange": 4,
  "tile-errors": 5,
  views: 5,
  "team-picker": 3,
  "group-strip": 2,
  "swap-and-sizes": 1,
  "agent-interrupt": 2,
  "split-and-move": 3,
  "permission-card": 2,
};

const SHIPPED: Record<string, { verb: string; owner: string }> = {
  "tab.close": { verb: "tile_close", owner: "tile-verbs" },
  "tile.resize": { verb: "tile_move", owner: "tile-verbs" },
  "tile.drop": { verb: "tile_move", owner: "tile-verbs" },
  "tile.replaceFocused": { verb: "tile_open", owner: "read-and-open" },
  "tabGrid.resize": { verb: "tile_move", owner: "tile-verbs" },
  "layout.preset": { verb: "group_arrange", owner: "tile-verbs" },
  "tile.reopen": { verb: "tile_open", owner: "read-and-open" },
  "tile.focusArrow": { verb: "tile_focus", owner: "tile-verbs" },
  "tile.joinSplit": { verb: "tile_move", owner: "tile-verbs" },
  "tab.pick": { verb: "tile_focus", owner: "tile-verbs" },
  "tab.reorder": { verb: "tile_move", owner: "tile-verbs" },
  "tile.closeKey": { verb: "tile_close", owner: "tile-verbs" },
  "tile.dragJoin": { verb: "tile_move", owner: "tile-verbs" },
  "tile.dragSplit": { verb: "tile_move", owner: "tile-verbs" },
  "tile.dragReorder": { verb: "tile_move", owner: "tile-verbs" },
  "layout.undo": { verb: "layout_undo", owner: "layout-undo" },
  "layout.redo": { verb: "layout_redo", owner: "layout-undo" },
  "tile.open": { verb: "tile_open", owner: "read-and-open" },
  "tile.pin": { verb: "tile_move", owner: "tile-verbs" },
  "tile.unpin": { verb: "tile_unpin", owner: "pins" },
  "overlay.open": { verb: "tile_focus", owner: "tile-verbs" },
  "tile.splitRight": { verb: "tile_move", owner: "tile-verbs" },
  "tile.splitDown": { verb: "tile_move", owner: "tile-verbs" },
  "tile.moveTo": { verb: "tile_move", owner: "tile-verbs" },
  "tile.pinnedEdge": { verb: "tile_move", owner: "tile-verbs" },
  "notFound.openMatch": { verb: "tile_move", owner: "tile-verbs" },
  "notFound.remove": { verb: "tile_close", owner: "tile-verbs" },
  "docTile.openSide": { verb: "tile_open", owner: "read-and-open" },
  "group.saveAs": { verb: "group_create", owner: "group-verbs" },
  "tile.moveKey": { verb: "tile_move", owner: "tile-verbs" },
  "tile.spanKey": { verb: "tile_span", owner: "tile-verbs" },
  "sizes.evenOut": { verb: "group_arrange", owner: "tile-verbs" },
  "sizes.divider": { verb: "group_arrange", owner: "tile-verbs" },
  "sizes.closeTile": { verb: "tile_close", owner: "tile-verbs" },
};

const ROW_KEYS = new Set(["id", "gesture", "verb", "owner", "pending", "gestureWork", "exempt"]);
const copy = (): GestureRow[] => table.map((row) => ({ ...row }));
const row = (id: string, rows: GestureRow[]): GestureRow => rows.find((r) => r.id === id)!;

describe("the golden gesture table", () => {
  it("has the schema on every row", () => {
    for (const r of table) {
      expect(
        Object.keys(r).every((k) => ROW_KEYS.has(k)),
        r.id,
      ).toBe(true);
      expect(typeof r.id, r.id).toBe("string");
      expect(r.gesture, r.id).toMatch(/\S/);
      expect(r.verb === null || typeof r.verb === "string", r.id).toBe(true);
      expect(r.owner === null || typeof r.owner === "string", r.id).toBe(true);
      expect(typeof r.pending, r.id).toBe("boolean");
      if (r.gestureWork !== undefined) expect(r.gestureWork, r.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      if (r.exempt !== undefined) expect(r.exempt, r.id).toMatch(/\S/);
    }
  });

  it("has dotted lower-camel ids", () => {
    for (const r of table) expect(r.id).toMatch(/^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*)+$/);
  });

  it("gives each gesture slug at least its row count", () => {
    const counts: Record<string, number> = {};
    for (const r of table)
      if (r.gestureWork) counts[r.gestureWork] = (counts[r.gestureWork] ?? 0) + 1;
    for (const [slug, least] of Object.entries(MIN_ROWS)) {
      expect(counts[slug] ?? 0, slug).toBeGreaterThanOrEqual(least);
    }
    expect(Object.keys(counts).sort()).toEqual(Object.keys(MIN_ROWS).sort());
  });

  it("names each shipped gesture's verb and owner, pending", () => {
    for (const [id, { verb, owner }] of Object.entries(SHIPPED)) {
      expect(row(id, table), id).toMatchObject({ verb, owner, pending: true });
      expect(row(id, table).gestureWork, id).toBeUndefined();
    }
  });

  it("gives an exempt row no verb", () => {
    for (const r of table.filter((r) => r.exempt !== undefined)) expect(r.verb, r.id).toBeNull();
  });

  it("carries no story id", () => {
    expect(readFileSync("tests/fixtures/tile-gestures.json", "utf8")).not.toMatch(/\b[A-Z]{2,}-/);
  });
});

describe("gestureTableProblems", () => {
  it("finds none on the committed table and registry", () => {
    expect(gestureTableProblems(table, GESTURE_IDS)).toEqual([]);
  });

  it("fails a row with no verb that is neither pending with an owner nor exempt", () => {
    const rows = copy();
    Object.assign(row("tile.drop", rows), { verb: null, pending: false });
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual([
      "tile.drop: no verb, and neither pending with an owner nor exempt",
    ]);
  });

  it("fails a pending row with no verb and no owner", () => {
    const rows = copy();
    Object.assign(row("docTile.edit", rows), { owner: null });
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual([
      "docTile.edit: no verb, and neither pending with an owner nor exempt",
    ]);
  });

  it("fails a pending row with a verb but no owner", () => {
    const rows = copy();
    Object.assign(row("tile.drop", rows), { owner: null });
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual(["tile.drop: pending with no owner"]);
  });

  it("fails an exempt row with a verb", () => {
    const rows = copy();
    Object.assign(row("views.fold", rows), { verb: "tile_focus" });
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual([
      "views.fold: exempt but names a verb",
    ]);
  });

  it("fails a registered gesture with no row", () => {
    const rows = copy().filter((r) => r.id !== "layout.preset");
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual([
      "layout.preset: registered but has no row",
    ]);
  });

  it("fails a row with no registered id and no gesture work", () => {
    const rows = copy();
    delete row("agentTile.view", rows).gestureWork;
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual([
      "agentTile.view: not registered and names no gesture work",
    ]);
  });

  it("fails a duplicate id", () => {
    const rows = [...copy(), { ...row("tab.pick", table) }];
    expect(gestureTableProblems(rows, GESTURE_IDS)).toEqual(["tab.pick: more than one row"]);
  });
});

describe("the gesture registry", () => {
  it("has unique ids and system saves, apart from each other", () => {
    expect(new Set(GESTURE_IDS).size).toBe(GESTURE_IDS.length);
    expect(new Set(SYSTEM_SAVES).size).toBe(SYSTEM_SAVES.length);
    expect(GESTURE_IDS.filter((id) => (SYSTEM_SAVES as readonly string[]).includes(id))).toEqual(
      [],
    );
  });

  it("accepts a registered gesture or system save as a layout cause, and nothing else", () => {
    expect(isLayoutCause({ gesture: "tile.resize" })).toBe(true);
    expect(isLayoutCause({ system: "rekey.team" })).toBe(true);
    for (const bad of [
      undefined,
      null,
      "tile.resize",
      {},
      { gesture: "tile.nope" },
      { system: "tile.resize" },
      { gesture: "rekey.team" },
      { gesture: "tile.resize", system: "rekey.team" },
    ]) {
      expect(isLayoutCause(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("the verb refusals table", () => {
  it("holds the reasons the tile and permission verbs give, each with text and a fix kind", () => {
    expect(Object.keys(refusals).sort()).toEqual([
      "askMismatch",
      "askOpen",
      "cliOnly",
      "flagOff",
      "noCallerTab",
      "noOpenAsk",
      "noSuchWindow",
      "notAgentLaunch",
      "otherTeam",
      "ownLaunchChain",
      "personOnly",
      "pinFirst",
      "remoteSession",
      "sessionHeld",
      "shownIn",
      "staleAsk",
      "unknownChoice",
      "windowsUnavailable",
    ]);
    for (const [reason, { text, fix }] of Object.entries(refusals)) {
      expect(text, reason).toMatch(/\S/);
      expect([null, "confirm", "windows", "choices"], reason).toContain(fix);
    }
    expect(refusals.noSuchWindow.fix).toBe("windows");
    expect(refusals.unknownChoice.fix).toBe("choices");
    expect(refusals.askOpen.text).toBe(
      "it is waiting on a permission ask; ask the person to answer on its card, or answer with permission_answer if you may",
    );
    expect(refusals.personOnly.text).toBe(
      "Only a person can allow this for the future; use the card or the CLI.",
    );
  });
});
