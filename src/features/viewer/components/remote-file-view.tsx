// SPDX-License-Identifier: MIT
/**
 * The read-only view of a file opened from the team's remote ({@link openFromRemote}): a page
 * renders in a sandboxed frame with no access to the app, Markdown renders as the viewer does,
 * anything else shows as text. It says plainly that the file is not on this Mac yet.
 */
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { localMachinePhrase } from "@/shared/lib/local-machine";
import { basename } from "@/shared/lib/path";

import { closeRemoteFile, useRemoteFileView } from "../lib/remote-file-view";
import { MarkdownPreviewPane } from "./markdown-preview-pane";

const viewOf = (path: string): "page" | "markdown" | "text" =>
  /\.html?$/i.test(path) ? "page" : /\.(md|markdown)$/i.test(path) ? "markdown" : "text";

export function RemoteFileView(): React.JSX.Element | null {
  const file = useRemoteFileView((s) => s.file);
  if (!file) return null;
  const view = viewOf(file.path);
  return (
    <Dialog open onOpenChange={(open) => !open && closeRemoteFile()}>
      <DialogContent className="flex h-[80vh] max-w-5xl flex-col" data-testid="remote-file-view">
        <DialogHeader>
          <DialogTitle>{basename(file.path)}</DialogTitle>
          <DialogDescription data-testid="remote-file-banner">
            From the team's remote, not on {localMachinePhrase()} yet.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto rounded border">
          {view === "page" ? (
            <iframe
              title={basename(file.path)}
              className="h-full w-full bg-white"
              sandbox="allow-scripts"
              srcDoc={file.text}
              data-testid="remote-file-page"
            />
          ) : view === "markdown" ? (
            <div className="p-3">
              <MarkdownPreviewPane content={file.text} proseInvert={false} />
            </div>
          ) : (
            <pre className="p-2 text-xs" data-testid="remote-file-text">
              {file.text}
            </pre>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={closeRemoteFile}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
