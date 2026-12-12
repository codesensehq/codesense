// SPDX-License-Identifier: MIT
/**
 * A file tile's Version history…: the commits that changed the file (`git log` of that one path),
 * newest first, with the file as it was at the picked one beside the list, and Restore, which puts
 * that version back on disk. The tile reloads it as any outside change; Restore is one more commit
 * to make, so it is itself undone by picking the version before.
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getErrorMessage } from "@/shared/lib/error-message";
import { basename } from "@/shared/lib/path";
import { fileHistory, fileRevisionText, type FileRevision } from "@/tauri/commands";

import { restoreFileRevision } from "../lib/file-ops";

/** How many versions the list asks for. */
const HISTORY_LIMIT = 50;

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function FileHistoryDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [revisions, setRevisions] = useState<FileRevision[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [preview, setPreview] = useState<
    { sha: string; text: string } | { sha: string; error: string } | null
  >(null);

  useEffect(() => {
    let live = true;
    fileHistory(path, HISTORY_LIMIT)
      .then((rows) => {
        if (!live) return;
        setRevisions(rows);
        setPicked(rows[0]?.sha ?? null);
      })
      .catch((e: unknown) => live && setFailure(getErrorMessage(e)));
    return () => {
      live = false;
    };
  }, [path]);

  useEffect(() => {
    if (!picked) return;
    let live = true;
    fileRevisionText(path, picked)
      .then((text) => live && setPreview({ sha: picked, text }))
      .catch((e: unknown) => live && setPreview({ sha: picked, error: getErrorMessage(e) }));
    return () => {
      live = false;
    };
  }, [path, picked]);

  const shown = preview?.sha === picked ? preview : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[70vh] max-w-4xl flex-col" data-testid="file-history">
        <DialogHeader>
          <DialogTitle>Version history · {basename(path)}</DialogTitle>
          <DialogDescription>Pick a version to preview it, then restore it.</DialogDescription>
        </DialogHeader>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        {revisions && revisions.length === 0 && (
          <p className="text-sm text-muted-foreground" data-testid="file-history-empty">
            No saved versions yet: this file isn't committed.
          </p>
        )}
        {revisions && revisions.length > 0 && (
          <div className="flex min-h-0 flex-1 gap-3">
            <ul className="w-64 shrink-0 overflow-y-auto" role="listbox" aria-label="Versions">
              {revisions.map((rev) => (
                <li key={rev.sha}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={rev.sha === picked}
                    data-revision={rev.sha}
                    className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-muted aria-selected:bg-muted"
                    onClick={() => setPicked(rev.sha)}
                  >
                    <span className="block truncate font-medium">{rev.subject}</span>
                    <span className="block truncate text-muted-foreground">
                      {rev.author} · {when(rev.at)} · {rev.shortSha}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <pre
              className="min-w-0 flex-1 overflow-auto rounded border p-2 text-xs"
              data-testid="file-history-preview"
              aria-label="Preview"
            >
              {shown
                ? "error" in shown
                  ? /binary/.test(shown.error)
                    ? "No preview for this version: it isn't a text file. You can still restore it."
                    : shown.error
                  : shown.text
                : "Loading…"}
            </pre>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            // A version with no preview (a Word or Excel file) restores all the same.
            disabled={!picked || !shown || ("error" in shown && !/binary/.test(shown.error))}
            onClick={() => {
              if (picked) void restoreFileRevision(path, picked).then((ok) => ok && onClose());
            }}
          >
            Restore this version
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
