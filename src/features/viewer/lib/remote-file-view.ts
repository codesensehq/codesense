// SPDX-License-Identifier: MIT
/**
 * A file someone opened that is on the team's remote but not on this Mac yet (D74): the open
 * fetches the remote and shows the file read-only, as the remote has it. Nothing is pulled: the
 * clone catches up when an agent syncs it.
 */
import { toast } from "sonner";
import { create } from "zustand";

import { resolveOpenPath } from "@/shared/lib/resolve-open-path";
import type { BridgeUpstreamFile } from "@/tauri/commands";

/** The remote file shown, if any. */
export const useRemoteFileView = create<{ file: BridgeUpstreamFile | null }>(() => ({
  file: null,
}));

export function closeRemoteFile(): void {
  useRemoteFileView.setState({ file: null });
}

/** Whether an open failed only because the file is not on this Mac. */
export function isNotFound(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith("not-found:");
}

/**
 * Shows `path` from the team's remote, read by `upstream` (a `#` fragment is dropped as the
 * opener drops it), with a short note while the remote is fetched. Rejects with the remote's
 * own error when it lacks the file too.
 */
export async function openFromRemote(
  path: string,
  upstream: (path: string) => Promise<BridgeUpstreamFile>,
): Promise<BridgeUpstreamFile> {
  return showFromRemote(async () => (await resolveOpenPath(path, upstream)).target);
}

/** Shows the file `read` finds on the team's remote, with the same note while it is fetched. */
export async function showFromRemote(
  read: () => Promise<BridgeUpstreamFile>,
): Promise<BridgeUpstreamFile> {
  const note = toast.loading("Fetching from the team's remote…");
  try {
    const file = await read();
    useRemoteFileView.setState({ file });
    return file;
  } finally {
    toast.dismiss(note);
  }
}
