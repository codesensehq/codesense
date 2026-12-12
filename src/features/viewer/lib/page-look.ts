// SPDX-License-Identifier: MIT
/**
 * How the page of a PDF, Word or Excel file is drawn, one choice per file type: "match" paints it
 * in the CodeSense theme (a dark page on a darker desk in a dark theme), "classic" in the familiar
 * light look (a white page on a light grey desk, inside the dark frame). Until a person chooses,
 * the type's own default applies (`FileAppSpec.page`: PDF opens Classic because the theme filter
 * turns photos wrong). The choice is local to this machine and survives a restart.
 */
import { useSyncExternalStore } from "react";

import { fileAppOf } from "@/shared/tiling/file-app";

export type PageLook = "match" | "classic";
export type PageType = "pdf" | "doc" | "sheet";

const STORAGE_KEY = "codesense:file-page-look";
const SAMPLE_PATH: Record<PageType, string> = { pdf: "a.pdf", doc: "a.docx", sheet: "a.xlsx" };

const isLook = (value: unknown): value is PageLook => value === "match" || value === "classic";

function read(): Partial<Record<PageType, PageLook>> {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null") as unknown;
    if (!stored || typeof stored !== "object") return {};
    const chosen: Partial<Record<PageType, PageLook>> = {};
    for (const type of Object.keys(SAMPLE_PATH) as PageType[]) {
      const value = (stored as Record<string, unknown>)[type];
      if (isLook(value)) chosen[type] = value;
    }
    return chosen;
  } catch {
    return {};
  }
}

let chosen = read();
const listeners = new Set<() => void>();

/** What a type opens with before the person chooses. */
const defaultLook = (type: PageType): PageLook =>
  fileAppOf(SAMPLE_PATH[type])?.page?.classic ? "classic" : "match";

export const pageLookOf = (type: PageType): PageLook => chosen[type] ?? defaultLook(type);

export function setPageLook(type: PageType, look: PageLook): void {
  if (pageLookOf(type) === look && chosen[type] === look) return;
  chosen = { ...chosen, [type]: look };
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(chosen));
  } catch {
    // A full or blocked store keeps the choice for this session only.
  }
  for (const listener of [...listeners]) listener();
}

export function subscribePageLook(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export const usePageLook = (type: PageType): PageLook =>
  useSyncExternalStore(subscribePageLook, () => pageLookOf(type));
