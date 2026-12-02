// SPDX-License-Identifier: MIT
import { createContext, type ReactNode } from "react";

/**
 * What an agent tile adds to its chat overlay, from the tile body down through its terminal tab:
 * the one activity row above the composer, and what stands in the composer's place while the
 * agent cannot take messages (a crash). Nothing outside an agent tile provides it.
 */
export interface ChatOverlayExtras {
  activity?: ReactNode;
  composerClosed?: ReactNode;
}

export const ChatOverlayExtrasContext = createContext<ChatOverlayExtras | null>(null);
