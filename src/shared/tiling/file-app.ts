// SPDX-License-Identifier: MIT
/**
 * The file-app contract: what a file type tells the tile frame about itself, so every file app
 * shares one tab bar, one save state and one ⋯ without each type growing its own controls. A
 * type registers one `FileAppSpec`; the frame reads it by the file's path (`fileAppOf`).
 *
 * `save: "auto"` types write their own file 1 s after the last edit and report it as the save
 * state (`file-save-state.ts`); `"none"` types are read-only and show a "Read only" chip. `modes`
 * puts a segmented switch in the tab bar; `appBar`, `statusLine` and `typeMenu` are the slots a
 * type fills for the strip under the bar, the strip under the body and the head of its ⋯. A
 * slot a type leaves unset draws nothing.
 */
import type { ComponentType } from "react";

import { getViewerFileType, type ViewerFileType } from "@/shared/lib/viewer-file-type";

export type FileAppSave = "auto" | "none";

export interface FileAppMode {
  id: string;
  label: string;
  /** The mode's shortcut as the menu shows it. */
  key?: string;
}

/** What a slot component is given: the tile it draws for. */
export interface FileAppSlotProps {
  tileKey: string;
}

export interface FileAppSpec {
  id: "markdown" | "html" | "code" | "excalidraw";
  label: string;
  save: FileAppSave;
  modes?: readonly FileAppMode[];
  /** The 28 px strip under the tab bar. */
  appBar?: ComponentType<FileAppSlotProps>;
  /** The strip under the body. */
  statusLine?: ComponentType<FileAppSlotProps>;
  /** The type's own ⋯ items, ahead of the shared ones. */
  typeMenu?: ComponentType<FileAppSlotProps>;
}

const specs = new Map<FileAppSpec["id"], FileAppSpec>();

/** Registers a file type's spec; a second registration under one id replaces the first. */
export function registerFileApp(spec: FileAppSpec): void {
  specs.set(spec.id, spec);
}

/** The registered specs, in registration order. */
export function fileApps(): readonly FileAppSpec[] {
  return [...specs.values()];
}

const SPEC_OF_VIEWER: Partial<Record<ViewerFileType, FileAppSpec["id"]>> = {
  markdown: "markdown",
  html: "html",
  excalidraw: "excalidraw",
  code: "code",
};

/** The spec for the file at `path`, or null for a type that is not a file app (an image). */
export function fileAppOf(path: string): FileAppSpec | null {
  const id = SPEC_OF_VIEWER[getViewerFileType(path)];
  return (id && specs.get(id)) ?? null;
}

// The four file apps of the first slice. Only Markdown saves its own text so far; a code tile
// turns to "auto" with its editor, and an HTML file stays a page.
// TODO(registry): move these into each type's registration once the tile registry lands.
registerFileApp({ id: "markdown", label: "Markdown", save: "auto" });
registerFileApp({ id: "html", label: "HTML", save: "none" });
registerFileApp({ id: "code", label: "Code", save: "none" });
registerFileApp({ id: "excalidraw", label: "Excalidraw", save: "auto" });
