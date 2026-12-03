// SPDX-License-Identifier: MIT
/**
 * A file tab's Related ▸, in its right-click menu and its tile's ⋯: the viewer's Related chip as
 * a submenu. Relate a file… opens the tile's picker, which its body draws so it outlives the
 * menu; the doc's supporting docs open in tiles (one the tiles can't take, as in the viewer), each
 * with its unlink; the notes that link the
 * doc are scanned while the submenu is open; New note about this makes one linked back. The
 * supporting docs come from the team's published tree, so they show once that team's view has
 * scanned it. A file tile never holds a read-only layered doc, so relating is always offered.
 */
import { FilePlus2, Link2, StickyNote, X } from "lucide-react";
import { useState, type SyntheticEvent } from "react";

import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { unrelateDoc } from "@/features/dashboard/lib/relate-doc";
import { DOC_TYPE_ICON } from "@/shared/lib/pipeline-graph/doc-type-icon";
import { useViewerStore } from "@/shared/stores/viewer-store";

import type { TileDocFile } from "../lib/tile-doc-file";
import { setTileFilePanel } from "../lib/tile-file-panels";
import { openFileInTiles } from "../lib/tile-key-actions";
import { useDocBacklinks } from "./use-doc-backlinks";
import { useDocNoteActions } from "./use-doc-note-actions";
import { useTileDocRelations } from "./use-tile-doc-relations";

const MUTED = { color: "var(--muted-foreground)" };
const stop = (event: SyntheticEvent) => event.stopPropagation();

export function FileRelatedMenu({ tileKey, file }: { tileKey: string; file: TileDocFile }) {
  const [open, setOpen] = useState(false);
  const { supportingDocs, docIdentity, resolveCtx } = useTileDocRelations(file).relations;
  const { backlinks, loading } = useDocBacklinks({
    enabled: open,
    activeTabPath: file.filePath,
    resolveCtx,
  });
  const { openNote, newNote } = useDocNoteActions(file.filePath, docIdentity);
  const count = supportingDocs.length;

  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger
        aria-label={`Related documents and notes${count > 0 ? `, ${count}` : ""}`}
      >
        Related
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 min-w-56 max-w-72 overflow-y-auto">
        <DropdownMenuItem onSelect={() => setTileFilePanel(tileKey, "relate", true)}>
          <Link2 size={12} style={MUTED} />
          Relate a file…
        </DropdownMenuItem>
        {count > 0 && (
          <>
            <SectionLabel label="Supporting docs" hint={`${count} linked`} />
            {supportingDocs.map((doc) => {
              const TypeIcon = (DOC_TYPE_ICON[doc.documentType] ?? DOC_TYPE_ICON.doc).icon;
              return (
                <DropdownMenuItem
                  key={doc.filePath}
                  className="group"
                  onSelect={() => {
                    if (openFileInTiles(file.teamKey, doc.filePath)) return;
                    useViewerStore.getState().openFile(file.teamKey, "", doc.filePath);
                  }}
                >
                  <TypeIcon size={13} style={MUTED} />
                  <span className="min-w-0 flex-1 truncate">{doc.fileName}</span>
                  <button
                    type="button"
                    title="Unlink this doc"
                    aria-label={`Unlink ${doc.fileName}`}
                    className="opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100 focus:opacity-100"
                    onPointerDown={stop}
                    onPointerUp={stop}
                    onClick={(event) => {
                      event.stopPropagation();
                      void unrelateDoc(file.filePath, doc.filePath);
                    }}
                  >
                    <X size={12} style={MUTED} />
                  </button>
                </DropdownMenuItem>
              );
            })}
          </>
        )}
        <SectionLabel label="My notes" hint={loading ? "scanning…" : `${backlinks.length} notes`} />
        {loading ? (
          <div className="px-2 py-1 text-xs" style={MUTED}>
            Scanning notes…
          </div>
        ) : backlinks.length > 0 ? (
          backlinks.map((note) => (
            <DropdownMenuItem key={note.id} onSelect={() => openNote(note.id)}>
              <StickyNote size={13} style={MUTED} />
              <span className="truncate">{note.title}</span>
            </DropdownMenuItem>
          ))
        ) : (
          <div className="px-2 py-1 text-xs" style={MUTED}>
            No notes link this doc yet.
          </div>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void newNote()}>
          <FilePlus2 size={12} style={MUTED} />
          New note about this
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A section's caption and its running count, as the Related chip draws them. */
function SectionLabel({ label, hint }: { label: string; hint: string }) {
  return (
    <DropdownMenuLabel className="flex items-baseline justify-between gap-2" style={MUTED}>
      <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em]">{label}</span>
      <span className="text-[11px] font-normal">{hint}</span>
    </DropdownMenuLabel>
  );
}
