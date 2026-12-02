// SPDX-License-Identifier: MIT
/**
 * A session's last lines, for a tile that can't show its terminal: the crashed agent's and the
 * offline machine's bodies. Read once from its host when the body mounts; the last read is kept
 * per session, so a machine that went offline still shows what it last said here.
 */
import { useEffect, useState } from "react";

import { getViewerState } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { heldRemotely, sessionTarget } from "@/shared/lib/terminal-layout-projection";
import { readTerminalText, type RuntimeSessionReference } from "@/tauri/commands";

import { lastLinesOf } from "./agent-crash-facts";

/** How many lines a body shows. */
const LAST_LINES = 8;

const lastRead = new Map<string, string[]>();

function referenceFor(sessionId: string): RuntimeSessionReference | null {
  const layout = getViewerState().terminalLayout;
  if (!layout || !heldRemotely(layout, sessionId)) return sessionId;
  return sessionTarget(layout, sessionId) ?? null;
}

/** `sessionId`'s last lines: the kept read at once, then the host's when it answers. */
export function useTerminalLastLines(sessionId: string | null): string[] | null {
  const [lines, setLines] = useState<{ sessionId: string; lines: string[] } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    const ref = referenceFor(sessionId);
    if (!ref) return;
    let live = true;
    readTerminalText(ref, LAST_LINES * 4, "normal")
      .then(({ text }) => {
        const read = lastLinesOf(text, LAST_LINES);
        lastRead.set(sessionId, read);
        if (live) setLines({ sessionId, lines: read });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sessionId]);
  if (!sessionId) return null;
  return lines?.sessionId === sessionId ? lines.lines : (lastRead.get(sessionId) ?? null);
}
