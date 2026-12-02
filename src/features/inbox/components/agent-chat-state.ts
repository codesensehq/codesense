// SPDX-License-Identifier: MIT
/**
 * What an agent tile hands the chat it holds, beyond what the chat reads itself: Interrupt while
 * a turn runs (■ in Send's place, and Esc in the composer), the Waiting line above the composer,
 * and the short tile's last messages. Only an agent tile provides it; every other chat reads
 * null and is drawn as it always was.
 */
import { createContext, useContext } from "react";

export interface AgentChatState {
  /** Interrupts the running turn; null while there is none to interrupt. */
  interrupt: (() => void) | null;
  /** The Waiting line, while the agent waits on the person. */
  waiting: string | null;
  /** How many of the newest messages the thread keeps (a short tile's three); null keeps all. */
  lastMessages: number | null;
}

export const AgentChatStateContext = createContext<AgentChatState | null>(null);

/** The agent tile's state for its chat, or null outside an agent tile. */
export function useAgentChatState(): AgentChatState | null {
  return useContext(AgentChatStateContext);
}
