// SPDX-License-Identifier: MIT
/**
 * What a code tile's status line reads from its editor: the language, the cursor and the file's
 * indentation. The code body reports it as the editor changes; the line under the tile draws it.
 */
import { useSyncExternalStore } from "react";

import type { CursorInfo, Indentation, LanguageId } from "@/shared/components/code-editor";

import type { FileCopy } from "./tile-file-edit";

export interface TileCodeStatus {
  language: LanguageId;
  cursor: CursorInfo | null;
  indentation: Indentation;
}

const statuses = new Map<string, TileCodeStatus>();
const listeners = new Set<() => void>();
const idOf = (key: string, copy: FileCopy) => `${copy}|${key}`;

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Sets (or, with null, clears) the status of the tile `key` of `copy`. */
export function setTileCodeStatus(key: string, copy: FileCopy, status: TileCodeStatus | null) {
  const id = idOf(key, copy);
  const prev = statuses.get(id);
  if (!status ? !prev : prev && sameStatus(prev, status)) return;
  if (status) statuses.set(id, status);
  else statuses.delete(id);
  for (const listener of [...listeners]) listener();
}

function sameStatus(a: TileCodeStatus, b: TileCodeStatus): boolean {
  return (
    a.language === b.language &&
    a.indentation.useTabs === b.indentation.useTabs &&
    a.indentation.size === b.indentation.size &&
    a.cursor?.line === b.cursor?.line &&
    a.cursor?.column === b.cursor?.column &&
    a.cursor?.selectedChars === b.cursor?.selectedChars &&
    a.cursor?.selections === b.cursor?.selections
  );
}

export function useTileCodeStatus(key: string, copy: FileCopy): TileCodeStatus | null {
  return useSyncExternalStore(subscribe, () => statuses.get(idOf(key, copy)) ?? null);
}

export function resetTileCodeStatusForTests(): void {
  statuses.clear();
}
