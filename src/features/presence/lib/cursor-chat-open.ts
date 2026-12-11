// SPDX-License-Identifier: MIT
/**
 * Which agents' cursor chats are open, and where each is docked (C8, C9): one chat per agent,
 * opened from its bubble or from any of its faces (its tab pill, its own tab, its edge face), and
 * docked where it opened, still while the agent works, until the person closes it.
 */
import { create } from "zustand";

type Point = { x: number; y: number };

/** Where a chat was opened from: the bubble at the cursor, or one of the agent's faces. */
export type ChatOpener = "cursor" | "pill" | "tab" | "edge";

export interface OpenChat {
  /** The point the chat docks beside, in window coordinates (as a cursor's tip would be). */
  tip: Point;
  from: ChatOpener;
}

/**
 * Two calls waiting on Trevor (C9 against D73; C10 against the 10 s idle fade). Each is a switch
 * until he answers:
 * - `edgeFaceOpensChat`: a click on the edge face opens the chat docked under it, whose header
 *   offers Follow; off, it follows the agent as D73 has it.
 * - `lastLineAtHome`: a done agent's cursor rests at home with its last line in a quiet bubble that
 *   opens the chat; off, it rests there with no bubble.
 */
export const CURSOR_CHAT_SWITCHES = { edgeFaceOpensChat: true, lastLineAtHome: true };

const useCursorChatOpen = create<{ bySession: Readonly<Record<string, OpenChat>> }>(() => ({
  bySession: {},
}));

/** Opens `session`'s chat docked at `tip` (or moves it there, when another face opens it). */
export function openCursorChat(session: string, tip: Point, from: ChatOpener): void {
  useCursorChatOpen.setState((s) => ({ bySession: { ...s.bySession, [session]: { tip, from } } }));
}

export function closeCursorChat(session: string): void {
  useCursorChatOpen.setState((s) => {
    if (!(session in s.bySession)) return s;
    const { [session]: _gone, ...rest } = s.bySession;
    return { bySession: rest };
  });
}

/** `session`'s open chat, or null while it is collapsed. */
export function useOpenCursorChat(session: string): OpenChat | null {
  return useCursorChatOpen((s) => s.bySession[session] ?? null);
}

/** The point a chat docks beside so that it sits just under a face's box (the chat draws 14 px
 *  right and 36 px below its point). */
export function underFace(box: DOMRect): Point {
  return { x: box.left - 14, y: box.bottom + 6 - 36 };
}

/** Tests: every chat collapsed. */
export function resetCursorChatsForTests(): void {
  useCursorChatOpen.setState({ bySession: {} });
}
