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
  /** The mode's shortcut, as a keystroke the menu formats for the platform. */
  key?: string;
}

/** What a slot component is given: the tile it draws for. */
export interface FileAppSlotProps {
  tileKey: string;
}

export interface FileAppSpec {
  id: "markdown" | "html" | "code" | "excalidraw" | "pdf" | "doc" | "sheet";
  label: string;
  save: FileAppSave;
  modes?: readonly FileAppMode[];
  /** The 28 px strip under the tab bar. */
  appBar?: ComponentType<FileAppSlotProps>;
  /** The strip under the body. */
  statusLine?: ComponentType<FileAppSlotProps>;
  /** The type's own ⋯ items, ahead of the shared ones. */
  typeMenu?: ComponentType<FileAppSlotProps>;
  /** A type whose page can follow the theme or be Classic (a white page on a light grey desk):
   *  `classic` is the look it opens with until the person chooses. */
  page?: { classic: boolean };
}

const specs = new Map<FileAppSpec["id"], FileAppSpec>();

/** Registers a file type's spec; a second registration under one id replaces the first. */
export function registerFileApp(spec: FileAppSpec): void {
  specs.set(spec.id, spec);
}

/** Fills a registered type's slots (the viewer owns the components, this module only the shape);
 *  does nothing for an id nobody registered. */
export function setFileAppSlots(
  id: FileAppSpec["id"],
  slots: Pick<FileAppSpec, "appBar" | "statusLine" | "typeMenu">,
): void {
  const spec = specs.get(id);
  if (spec) specs.set(id, { ...spec, ...slots });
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
  pdf: "pdf",
  doc: "doc",
  sheet: "sheet",
};

/** The spec for the file at `path`, or null for a type that is not a file app (an image). */
export function fileAppOf(path: string): FileAppSpec | null {
  const id = SPEC_OF_VIEWER[getViewerFileType(path)];
  return (id && specs.get(id)) ?? null;
}

/** Rendered · Source, for the files that show as a page and have text under it. */
export const RENDERED_SOURCE_MODES: readonly FileAppMode[] = [
  { id: "rendered", label: "Rendered" },
  { id: "source", label: "Source", key: "CmdOrCtrl+Shift+V" },
];

// The four file apps of the first slice. Markdown and HTML save their text from Source (their
// Rendered mode is read-only, so it shows no save state), and code saves from its editor.
// The slot components (`appBar`, `statusLine`) are registered by the viewer, which draws them.
// TODO(registry): move these into each type's registration once the tile registry lands.
registerFileApp({ id: "markdown", label: "Markdown", save: "auto", modes: RENDERED_SOURCE_MODES });
registerFileApp({ id: "html", label: "HTML", save: "auto", modes: RENDERED_SOURCE_MODES });
registerFileApp({ id: "code", label: "Code", save: "auto" });
registerFileApp({ id: "excalidraw", label: "Excalidraw", save: "auto" });
// The second slice: read-only viewers for PDF, Word and Excel, each with a page that follows the
// theme or shows Classic. PDF opens Classic, because the theme filter turns photos wrong.
registerFileApp({ id: "pdf", label: "PDF", save: "none", page: { classic: true } });
registerFileApp({ id: "doc", label: "Word", save: "none", page: { classic: false } });
registerFileApp({ id: "sheet", label: "Excel", save: "none", page: { classic: false } });
