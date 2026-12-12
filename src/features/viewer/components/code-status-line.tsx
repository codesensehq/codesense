// SPDX-License-Identifier: MIT
/**
 * A code tile's status line under its body: language · Ln, Col · Spaces · encoding, as an editor
 * reads them. Nothing shows until the editor has reported, and a file the tile will not open (too
 * large, binary) has no editor to report.
 */
import { indentationLabel, languageLabel } from "@/shared/components/code-editor";
import type { FileAppSlotProps } from "@/shared/tiling/file-app";

import { useTileCodeStatus } from "../lib/tile-code-status";
import { useFileCopy } from "../lib/tile-file-copy";

export function CodeStatusLine({ tileKey }: FileAppSlotProps) {
  const copy = useFileCopy();
  const status = useTileCodeStatus(tileKey, copy);
  if (!status) return null;
  const { cursor } = status;
  return (
    <div
      role="status"
      aria-live="off"
      data-testid="code-status-line"
      className="flex h-6 min-w-0 flex-shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap border-t border-[var(--border)] px-2.5 text-[0.7rem] text-muted-foreground"
    >
      <span data-field="language">{languageLabel(status.language)}</span>
      {cursor && (
        <>
          <span aria-hidden>·</span>
          <span data-field="cursor" className="tabular-nums">
            Ln {cursor.line}, Col {cursor.column}
            {cursor.selections > 1
              ? ` (${cursor.selections} cursors)`
              : cursor.selectedChars > 0
                ? ` (${cursor.selectedChars} selected)`
                : ""}
          </span>
        </>
      )}
      <span aria-hidden>·</span>
      <span data-field="indentation">{indentationLabel(status.indentation)}</span>
      <span aria-hidden>·</span>
      <span data-field="encoding">UTF-8</span>
    </div>
  );
}
