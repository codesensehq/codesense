// SPDX-License-Identifier: MIT
/**
 * A file tab's own items, on its right-click menu and in its tile's ⋯ while it is the shown tab:
 * Related ▸, Metadata, Copy path, then Export to PDF. Metadata opens the tile's band, which its
 * body draws, and is hidden while the tile edits, as the viewer's chip is. Where this OS can't
 * export, Export to PDF stays, inert, and says why under its label.
 */
import { DropdownMenuCheckboxItem, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCopyToClipboard } from "@/shared/hooks/use-copy-to-clipboard";
import { notYetAvailableSentence, useCapability } from "@/shared/lib/capabilities";

import { canExportToPdf, exportViewerToPdf } from "../lib/export-pdf";
import { useTileDocFile } from "../lib/tile-doc-file";
import { useTileFileEditing } from "../lib/tile-file-edit";
import { setTileFilePanel, useTileFilePanel } from "../lib/tile-file-panels";
import { FileRelatedMenu } from "./file-related-menu";

export function FileTabMenu({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  const { handleCopy } = useCopyToClipboard();
  const pdfExport = useCapability("pdf-export");
  const editing = useTileFileEditing(tileKey);
  const metadataOpen = useTileFilePanel(tileKey, "metadata");
  if (!file) return null;
  return (
    <>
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
    </>
  );
}
