// SPDX-License-Identifier: MIT
/**
 * A file tab's own items, on its right-click menu and in its tile's ⋯ while it is the shown tab:
 * Related ▸, Metadata, Copy path, Export to PDF, Snapshot to context (HTML only, while its page is
 * live), then Show team version while the tile shows a
 * private override (Show private version once the team's file shows). Metadata opens the tile's
 * band, which its body draws. Metadata and the version item are hidden while the tile edits, so
 * an edit never changes files under it. Where this OS can't export, Export to PDF stays, inert,
 * and says why under its label.
 */
import { DropdownMenuCheckboxItem, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCopyToClipboard } from "@/shared/hooks/use-copy-to-clipboard";
import { notYetAvailableSentence, useCapability } from "@/shared/lib/capabilities";
import { requestSnapshot, useCanSnapshot } from "@/shared/lib/snapshot-request";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";

import { canExportToPdf, exportViewerToPdf } from "../lib/export-pdf";
import { isMarkdownFile, useTileDocFile } from "../lib/tile-doc-file";
import { toggleTileFileEditing, useTileFileEditing, type FileCopy } from "../lib/tile-file-edit";
import { setTileFilePanel, useTileFilePanel } from "../lib/tile-file-panels";
import { showTilePrivateVersion, useTilePrivateOverride } from "../lib/tile-private-override";
import { FileRelatedMenu } from "./file-related-menu";

export function FileTabMenu({ tileKey, copy = "tiles" }: { tileKey: string; copy?: FileCopy }) {
  const file = useTileDocFile(tileKey);
  const { handleCopy } = useCopyToClipboard();
  const pdfExport = useCapability("pdf-export");
  const editing = useTileFileEditing(tileKey, copy);
  const metadataOpen = useTileFilePanel(tileKey, "metadata");
  const mine = useTilePrivateOverride(tileKey);
  const canSnapshot = useCanSnapshot(file?.filePath ?? "");
  if (!file) return null;
  return (
    <>
      {/* TODO(modes): stopgap for the Rendered/Source switch (a later change); remove with it. */}
      {isMarkdownFile(file.filePath) && (
        <DropdownMenuItem onSelect={() => toggleTileFileEditing(tileKey, copy)}>
          {editing ? "Show rendered" : "Edit source"}
        </DropdownMenuItem>
      )}
      <FileRelatedMenu tileKey={tileKey} file={file} />
      {!editing && (
        <DropdownMenuCheckboxItem
          checked={metadataOpen}
          onCheckedChange={(on) => setTileFilePanel(tileKey, "metadata", on)}
        >
          Metadata
        </DropdownMenuCheckboxItem>
      )}
      <DropdownMenuItem onSelect={() => handleCopy(file.filePath)}>Copy path</DropdownMenuItem>
      {canExportToPdf(file.filePath) &&
        (pdfExport.on ? (
          <DropdownMenuItem
            onSelect={() => void exportViewerToPdf(file.filePath, file.teamContentPath)}
          >
            Export to PDF
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled className="flex flex-col items-start">
            Export to PDF
            <span className="text-xs text-muted-foreground">
              {notYetAvailableSentence(pdfExport)}
            </span>
          </DropdownMenuItem>
        ))}
      {getViewerFileType(file.filePath) === "html" && (
        <DropdownMenuItem disabled={!canSnapshot} onSelect={() => requestSnapshot(file.filePath)}>
          Snapshot to context
        </DropdownMenuItem>
      )}
      {mine && !editing && (
        <DropdownMenuItem onSelect={() => showTilePrivateVersion(tileKey, !mine.shown)}>
          {mine.shown ? "Show team version" : "Show private version"}
        </DropdownMenuItem>
      )}
    </>
  );
}
