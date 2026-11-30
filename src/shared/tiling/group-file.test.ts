// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildRootWorkspaceId } from "../lib/team-key";
import { storyIdFromPath } from "../lib/worktree/resolve";
import { genericWorkspaceId } from "../stores/viewer-store";
import type {
  Axis,
  ClosedEntry as SavedClosedEntry,
  GroupFile,
  LeafPlace as SavedLeafPlace,
  OwnerKind,
  SavedNode,
} from "./group-file.generated";
import { type LeafPlace, parseMosaicNode, serializeMosaicNode } from "./mosaic-tree";
import { closeKey, closeTile, type ClosedEntry } from "./tile-keys";

// The same file the Rust store's tests read and write, so the two sides share one shape.
const fixture: GroupFile = JSON.parse(readFileSync("tests/fixtures/group-file-v2.json", "utf8"));

describe("the group file's tree", () => {
  it("is the kit's saved-leaf shape: it parses and serializes back unchanged", () => {
    expect(fixture.version).toBe(2);
    const parsed = parseMosaicNode(fixture.root);
    expect(parsed).not.toBeNull();
    const saved: SavedNode | null = serializeMosaicNode(parsed);
    expect(saved).toEqual(fixture.root);
  });
});

describe("the Rust-generated unions", () => {
  // A new Rust variant makes these lists fail to type-check until they name it.
  const owners: OwnerKind[] = ["workspace", "group", "starter"];
  const axes: Axis[] = ["row", "column"];
  const splitAxes = (node: SavedNode | null): Axis[] =>
    node?.kind === "split" ? [node.axis, ...node.children.flatMap(splitAxes)] : [];

  it("holds every owner and split axis the fixture uses", () => {
    expect(owners).toContain(fixture.owner);
    for (const axis of splitAxes(fixture.root)) expect(axes).toContain(axis);
  });
});

describe("the file's closes", () => {
  // The kit's entry and the Rust one are one shape: each assigns to the other, or this fails to
  // type-check.
  const toFile = (entry: ClosedEntry): SavedClosedEntry => entry;
  const fromFile = (entry: SavedClosedEntry): ClosedEntry => entry;
  const placeToFile = (place: LeafPlace): SavedLeafPlace => place;
  const placeFromFile = (place: SavedLeafPlace): LeafPlace => place;

  it("write a kit entry of either form as the file holds it", () => {
    const tree = parseMosaicNode({
      kind: "split",
      axis: "row",
      children: [
        { kind: "leaf", id: "ws-a", workspaceId: "ws-a" },
        { kind: "leaf", id: "ws-b", workspaceId: "ws-b" },
      ],
      sizes: [40, 60],
    });
    const cells = new Map([["ws-b", { keys: ["ws-b", "doc:o:t/x.md"], active: "ws-b" }]]);
    const tile = closeTile({ tree, cells }, "ws-a")!.entry;
    const tab = closeKey({ tree, cells }, "ws-b", "doc:o:t/x.md")!.entry;
    for (const entry of [tile, tab]) {
      const file: GroupFile = { ...fixture, closed: [toFile(entry)] };
      expect(fromFile(JSON.parse(JSON.stringify(file)).closed[0])).toEqual(entry);
    }
    expect(JSON.stringify(toFile(tile))).toBe(
      '{"kind":"tile","tileKey":"ws-a","tabs":["ws-a"],"active":"ws-a",' +
        '"place":{"parent":[],"index":0,"axis":"row","sizes":[40,60]}}',
    );
    if (tile.kind !== "tile" || !tile.place) throw new Error("the tile keeps its place");
    expect(placeFromFile(placeToFile(tile.place))).toEqual(tile.place);
  });
});

describe("the leaf-id fixture", () => {
  const rows: { leaf: string; layer: string; valid: boolean }[] = JSON.parse(
    readFileSync("tests/fixtures/leaf-keys.json", "utf8"),
  ).refs;
  const valid = (leaf: string, layer: string) =>
    rows.some((r) => r.leaf === leaf && r.layer === layer && r.valid);

  it("holds the ids the viewer mints for a generic, a story and a root workspace", () => {
    const minted = [
      genericWorkspaceId("/home/me/code/app"),
      storyIdFromPath("/repo/docs/DEMO-63-cli-overlay.story.md"),
    ];
    expect(minted).toEqual(["generic:/home/me/code/app", "DEMO-63-cli-overlay.story"]);
    minted.push(buildRootWorkspaceId({ owner: "acme", repo: "app" }));
    expect(minted[2]).toBe("root:acme/app");
    for (const id of minted) {
      expect(valid(id, "private"), `${id} is valid in the private layer`).toBe(true);
      expect(valid(id, "shared"), `${id} is refused in a shared layer`).toBe(false);
      expect(rows.some((r) => r.leaf === id && r.layer === "shared")).toBe(true);
    }
  });
});
