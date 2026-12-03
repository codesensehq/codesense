// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { WorkspaceChatMessage } from "@/tauri/commands";
import type { ChatDensity } from "../lib/chat-density";
import { WorkspaceChatSystemRow } from "./workspace-chat-system-row";

export interface WorkspaceChatSystemFoldProps {
  rows: readonly WorkspaceChatMessage[];
  summary: string;
  density: ChatDensity;
}

/** A run of join and leave rows as one muted line; the toggle shows the individual rows. */
export function WorkspaceChatSystemFold({
  rows,
  summary,
  density,
}: WorkspaceChatSystemFoldProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="wc-sys wc-sys--fold" data-testid="workspace-chat-system-fold">
        <button
          type="button"
          className="wc-sys__fold"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="wc-sys__text">{summary}</span>
          <span className="wc-sys__more">{open ? "Hide" : `Show ${rows.length}`}</span>
        </button>
      </div>
      {open &&
        rows.map((row) => (
          <WorkspaceChatSystemRow
            key={`sys-${row.messageId}`}
            text={row.text}
            createdAtMs={row.createdAtMs}
            density={density}
          />
        ))}
    </>
  );
}
