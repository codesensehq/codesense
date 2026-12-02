// SPDX-License-Identifier: MIT
/**
 * The one-time tip in an agent tile's chat: the agent's CLI is behind the Chat | CLI switch, one
 * ⌘I away. Dismissed once, it stays dismissed (a persisted global flag, as the CLI empty state's
 * shortcuts hint).
 */
import { X } from "lucide-react";

import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

export function AgentFlipHint() {
  const seen = useViewerStore((s) => s.agentFlipHintSeen);
  const markSeen = useViewerStore((s) => s.markAgentFlipHintSeen);
  const shortcut = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-agent-inbox"));
  if (seen) return null;
  return (
    <div className="ibx-ov-hint" role="note" data-testid="agent-flip-hint">
      <span className="ibx-ov-hint-words">
        The CLI is one click away{shortcut ? ` · ${shortcut}` : ""}
      </span>
      <button
        type="button"
        className="ibx-ov-hint-close"
        aria-label="Dismiss tip"
        onClick={markSeen}
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  );
}
