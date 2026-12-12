// SPDX-License-Identifier: MIT
import { FileWarning } from "lucide-react";

import { Button } from "@/components/ui/button";
import { basename } from "@/shared/lib/path";
import { fileOpenDefault } from "@/tauri/commands";

/**
 * What a read-only file app shows in place of a file it won't draw: one that is over its size
 * gate, one it can't read, or a type whose viewer comes later. Open in default app hands the file
 * to the system's app for it.
 */
export function FileGatePlaceholder({
  filePath,
  message,
  detail,
  testId = "file-gate-placeholder",
}: {
  filePath: string;
  message: string;
  detail?: string;
  testId?: string;
}) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center"
      data-testid={testId}
    >
      <FileWarning className="size-8 text-muted-foreground" aria-hidden />
      <div className="space-y-1">
        <p className="text-sm font-medium">{message}</p>
        <p className="font-mono text-xs text-muted-foreground">{basename(filePath)}</p>
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </div>
      <Button size="sm" variant="outline" onClick={() => void fileOpenDefault(filePath)}>
        Open in default app
      </Button>
    </div>
  );
}
