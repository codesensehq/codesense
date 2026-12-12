// SPDX-License-Identifier: MIT
/**
 * A file tab's own items, on its right-click menu and in its tile's ⋯ while it is the shown tab.
 * The list is one for every file app (Markdown, HTML, code, Excalidraw), in this order: the type's
 * own items (Rendered · Source in a tile too narrow to draw the switch in its bar, Snapshot to
 * context for HTML), then New ‹type›, Rename…, Duplicate, Move to…, Version history…, Metadata,
 * Related ▸, Export as ▸, Share…, Copy path, Reveal in Finder, Open in default app, then Show team
 * version while the tile shows a private override (Show private version once the team's file
 * shows). Rename edits the tab's name in place (a double-click on the name does too). Metadata opens
 * the tile's band, which its body draws, and is off while the tile edits, so an edit never changes
 * files under it. Move to… and Share… are in the list but off until a later slice, and say so;
 * Export as ▸ is off per format where this OS or the type can't make it, and says why.
 */
import type { ReactNode } from "react";

import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useCopyToClipboard } from "@/shared/hooks/use-copy-to-clipboard";
import { notYetAvailableSentence, useCapability } from "@/shared/lib/capabilities";
import { requestSnapshot, useCanSnapshot } from "@/shared/lib/snapshot-request";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";
import { fileAppOf } from "@/shared/tiling/file-app";
import { fileOpenDefault, fileReveal } from "@/tauri/commands";

import {
  canExportToHtml,
  canExportToPdf,
  exportMarkdownToHtml,
  exportViewerToPdf,
} from "../lib/export-pdf";
import { duplicateFileTile, newFileLike } from "../lib/file-ops";
import { useTileDocFile } from "../lib/tile-doc-file";
import { useTileFileEditing, type FileCopy } from "../lib/tile-file-edit";
import { setTileFilePanel, useTileFilePanel } from "../lib/tile-file-panels";
import { showTilePrivateVersion, useTilePrivateOverride } from "../lib/tile-private-override";
import { requestTabRename } from "../lib/terminal-tab-keys";
import { FileModeItems } from "./file-mode-switch";
import { FileRelatedMenu } from "./file-related-menu";

/** What the New item names, by file app. */
const NEW_LABEL = {
  markdown: "New Markdown",
  html: "New HTML",
  code: "New file",
  excalidraw: "New drawing",
} as const;

/** The types a new empty file of the same kind makes no sense for: the app only reads them. */
const hasNew = (id: string | undefined): id is keyof typeof NEW_LABEL =>
  id === undefined || id in NEW_LABEL;

/** An item that is in the list but off, with why on hover (the item itself takes no pointer). */
function OffItem({ children, why }: { children: ReactNode; why: string }) {
  return (
    <span title={why} data-off-reason={why} className="block">
      <DropdownMenuItem disabled>{children}</DropdownMenuItem>
    </span>
  );
}

const SLICE = "Not in this slice yet";

export function FileTabMenu({ tileKey, copy = "tiles" }: { tileKey: string; copy?: FileCopy }) {
  const file = useTileDocFile(tileKey);
  const { handleCopy } = useCopyToClipboard();
  const pdfExport = useCapability("pdf-export");
  const editing = useTileFileEditing(tileKey, copy);
  const metadataOpen = useTileFilePanel(tileKey, "metadata");
  const mine = useTilePrivateOverride(tileKey);
  const canSnapshot = useCanSnapshot(file?.filePath ?? "");
  if (!file) return null;
  const spec = fileAppOf(file.filePath);
  const TypeMenu = spec?.typeMenu;
  const type = getViewerFileType(file.filePath);
  const path = file.filePath;
  return (
    <>
      {spec?.modes && <FileModeItems tileKey={tileKey} modes={spec.modes} copy={copy} />}
      {TypeMenu && <TypeMenu tileKey={tileKey} />}
      {type === "html" && (
        <DropdownMenuItem disabled={!canSnapshot} onSelect={() => requestSnapshot(path)}>
          Snapshot to context
        </DropdownMenuItem>
      )}
      {hasNew(spec?.id) && (
        <DropdownMenuItem onSelect={() => void newFileLike(tileKey)}>
          {NEW_LABEL[spec?.id ?? "code"]}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => requestTabRename(tileKey)}>Rename…</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void duplicateFileTile(tileKey)}>
        Duplicate
      </DropdownMenuItem>
      <OffItem why={`${SLICE}: drag the tab to another tile, or use Move to below`}>
        Move to…
      </OffItem>
      <DropdownMenuItem onSelect={() => setTileFilePanel(tileKey, "history", true)}>
        Version history…
      </DropdownMenuItem>
      <DropdownMenuCheckboxItem
        checked={metadataOpen}
        disabled={editing}
        onCheckedChange={(on) => setTileFilePanel(tileKey, "metadata", on)}
      >
        Metadata
      </DropdownMenuCheckboxItem>
      <FileRelatedMenu tileKey={tileKey} file={file} />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Export as</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {canExportToPdf(path) && pdfExport.on ? (
            <DropdownMenuItem onSelect={() => void exportViewerToPdf(path, file.teamContentPath)}>
              PDF
            </DropdownMenuItem>
          ) : (
            <OffItem
              why={
                canExportToPdf(path)
                  ? notYetAvailableSentence(pdfExport)
                  : "PDF export is for Markdown and HTML files"
              }
            >
              PDF
            </OffItem>
          )}
          {canExportToHtml(path) && (
            <DropdownMenuItem onSelect={() => void exportMarkdownToHtml(path)}>
              HTML
            </DropdownMenuItem>
          )}
          {type === "excalidraw" && (
            <>
              <OffItem why={`${SLICE}: export a drawing as PNG`}>PNG</OffItem>
              <OffItem why={`${SLICE}: export a drawing as SVG`}>SVG</OffItem>
            </>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <OffItem why={`${SLICE}: sharing a file`}>Share…</OffItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => handleCopy(path)}>Copy path</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void fileReveal(path)}>Reveal in Finder</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void fileOpenDefault(path)}>
        Open in default app
      </DropdownMenuItem>
      {mine && !editing && (
        <DropdownMenuItem onSelect={() => showTilePrivateVersion(tileKey, !mine.shown)}>
          {mine.shown ? "Show team version" : "Show private version"}
        </DropdownMenuItem>
      )}
    </>
  );
}
