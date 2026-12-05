// SPDX-License-Identifier: MIT
// Generated from the Rust `groups::shape` module by its `ts_type` test. Do not edit.

export interface GroupFile {
  closed?: ClosedEntry[];
  owner: OwnerKind;
  rev: number;
  root: SavedNode | null;
  version: number;
}

export type Axis = "row" | "column";

export type ClosedEntry =
  | {
      active: string;
      kind: "tile";
      minimized?: boolean;
      name?: string;
      place: LeafPlace | null;
      tabs: string[];
      tileKey: string;
    }
  | { index: number; kind: "tab"; tab: string; tileKey: string };

export interface LeafPlace {
  axis: Axis;
  index: number;
  parent: number[];
  sizes: number[];
}

export type OwnerKind = "workspace" | "group" | "starter";

export type SavedNode =
  | { active?: string; id: string; kind: "leaf"; tabs?: string[]; workspaceId: string }
  | { axis: Axis; children: SavedNode[]; kind: "split"; sizes: number[] };
