// SPDX-License-Identifier: MIT
import { createContext, type ReactNode } from "react";

/**
 * What an agent tile adds to its chat overlay, from the tile body down through its terminal tab:
 * the one activity row above the composer, and what stands in the composer's place while the
 * agent cannot take messages (a crash). A workspace leaf, whose tabs each hold an agent, gives the
 * row per session instead (`activityOf`).
 */
export interface ChatOverlayExtras {
  activity?: ReactNode;
  /** The activity row for the chat of `sessionId`, where one provider holds several agents. */
  activityOf?: (sessionId: string) => ReactNode;
  composerClosed?: ReactNode;
}

export const ChatOverlayExtrasContext = createContext<ChatOverlayExtras | null>(null);
