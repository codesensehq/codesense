// SPDX-License-Identifier: MIT
/**
 * A file tab's own items, on its right-click menu and in its tile's ⋯ while it is the shown tab:
 * Copy path, then Export to PDF. Where this OS can't export, Export to PDF stays, inert, and says
 * why under its label.
 */
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCopyToClipboard } from "@/shared/hooks/use-copy-to-clipboard";
import { notYetAvailableSentence, useCapability } from "@/shared/lib/capabilities";

import { canExportToPdf, exportViewerToPdf } from "../lib/export-pdf";
import { useTileDocFile } from "../lib/tile-doc-file";

export function FileTabMenu({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  const { handleCopy } = useCopyToClipboard();
  const pdfExport = useCapability("pdf-export");
  if (!file) return null;
  return (
    <>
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
