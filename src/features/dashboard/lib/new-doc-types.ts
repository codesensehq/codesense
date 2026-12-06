// SPDX-License-Identifier: MIT
/**
 * What the New menu can create by hand. One registry-shaped list: each editable file type is one
 * entry, so adding a type means adding one entry here. It is static until the tile-type registry
 * lands, which then supplies the same `{ label, icon, extension, starter }` for each type and
 * replaces this list; the fixed rows below stay as they are.
 */
import { FileText, Folder, FilePlus2, Shapes, type LucideIcon } from "lucide-react";

import { BLANK_SCENE } from "./excalidraw-scene";

export interface NewDocType {
  id: string;
  label: string;
  icon: LucideIcon;
  /** With its dot: `.md`. */
  extension: string;
  /** What the new file holds. */
  starter: string;
  /** The name before a number and the extension: `Untitled`. */
  startName: string;
}

export const NEW_DOC_TYPES: readonly NewDocType[] = [
  {
    id: "markdown",
    label: "Markdown doc",
    icon: FileText,
    extension: ".md",
    starter: "",
    startName: "Untitled",
  },
  {
    id: "excalidraw",
    label: "Excalidraw drawing",
    icon: Shapes,
    extension: ".excalidraw",
    starter: JSON.stringify({ type: "excalidraw", version: 2, ...BLANK_SCENE }, null, 2),
    startName: "Untitled drawing",
  },
];

/** The rows after the types: a folder, and a file you name and type the extension of. */
export interface NewFixedRow {
  id: "folder" | "other";
  label: string;
  icon: LucideIcon;
}

export const NEW_FOLDER: NewFixedRow = { id: "folder", label: "Folder", icon: Folder };
export const NEW_OTHER: NewFixedRow = { id: "other", label: "Other file…", icon: FilePlus2 };

/** What a New pick creates: a registered type, a folder, or a file of any name. */
export type NewPick = NewDocType | NewFixedRow;

export const NEW_PICKS: readonly NewPick[] = [...NEW_DOC_TYPES, NEW_FOLDER, NEW_OTHER];

/** The name a new folder starts with. */
export const NEW_FOLDER_NAME = "New folder";

/** The name an "Other file…" starts with: no extension, so the row opens as plain code until
 *  it is named. */
export const NEW_OTHER_NAME = "Untitled";

/** The pick with `id`, or undefined. */
export function newPickById(id: string): NewPick | undefined {
  return NEW_PICKS.find((p) => p.id === id);
}

/** The picks whose label contains `filter`, case-insensitive; all of them for an empty filter. */
export function filterNewPicks(filter: string): NewPick[] {
  const q = filter.trim().toLowerCase();
  return NEW_PICKS.filter((p) => p.label.toLowerCase().includes(q));
}
