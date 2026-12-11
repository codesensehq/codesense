// SPDX-License-Identifier: MIT
/**
 * Which agents' cursor chats are open, and where each is docked (C8, C9): one chat per agent,
 * opened from its bubble or from any of its faces (its tab pill, its own tab, its edge face), and
 * docked where it opened, still while the agent works, until the person closes it. The person may
 * drag it by its header (remembered per agent, so it reopens there) or minimise it to a strip; its
 * tether runs to the cursor either way.
 */
import { create } from "zustand";

type Point = { x: number; y: number };
/** A dragged chat's top-left corner, in window coordinates. */
export type ChatAt = { left: number; top: number };

/** Where a chat was opened from: the bubble at the cursor, or one of the agent's faces. */
export type ChatOpener = "cursor" | "pill" | "tab" | "edge";

export interface OpenChat {
  /** The point the chat docks beside, in window coordinates (as a cursor's tip would be). */
  tip: Point;
  from: ChatOpener;
  /** Where the person dragged it: it stays there, not beside `tip`. */
  at?: ChatAt;
  /** Shrunk to its header strip (face, name, latest line); its tether still runs. */
  minimized?: boolean;
}

/**
 * Two decided calls, kept as switches the tests flip:
 * - `edgeFaceOpensChat` (C9 over D73): a click on the edge face opens the chat docked under it,
 *   whose header offers Follow; off, it follows the agent as D73 has it.
 * - `lastLineAtHome` (C10): a done agent's cursor rests at home with its last line in a quiet
 *   bubble that opens the chat; off, it rests there with no bubble.
 */
export const CURSOR_CHAT_SWITCHES = { edgeFaceOpensChat: true, lastLineAtHome: true };

const useCursorChatOpen = create<{ bySession: Readonly<Record<string, OpenChat>> }>(() => ({
  bySession: {},
}));

/** Where the person last dragged each agent's chat, kept across restarts in local storage. */
const AT_KEY = "codesense.cursor-chat.at";
function rememberedAt(): Record<string, ChatAt> {
  try {
    const raw = globalThis.localStorage?.getItem(AT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, ChatAt>) : {};
  } catch {
    return {};
  }
}
function remember(session: string, at: ChatAt): void {
  try {
    globalThis.localStorage?.setItem(AT_KEY, JSON.stringify({ ...rememberedAt(), [session]: at }));
  } catch {
    // Remembered for this run only.
  }
}

/** Opens `session`'s chat docked at `tip` (or moves it there, when another face opens it). From
 *  the bubble it opens where the person last dragged it, when they did; a face docks it under
 *  itself. */
export function openCursorChat(session: string, tip: Point, from: ChatOpener): void {
  const at = from === "cursor" ? rememberedAt()[session] : undefined;
  useCursorChatOpen.setState((s) => ({
    bySession: { ...s.bySession, [session]: { tip, from, ...(at ? { at } : {}) } },
  }));
}

/** The person dragged `session`'s chat to `at`: it stays there, and reopens there. */
export function moveCursorChat(session: string, at: ChatAt): void {
  remember(session, at);
  useCursorChatOpen.setState((s) => {
    const open = s.bySession[session];
    return open ? { bySession: { ...s.bySession, [session]: { ...open, at } } } : s;
  });
}

/** Minimises `session`'s open chat to its strip, or restores it. */
export function minimizeCursorChat(session: string, minimized: boolean): void {
  useCursorChatOpen.setState((s) => {
    const open = s.bySession[session];
    return open ? { bySession: { ...s.bySession, [session]: { ...open, minimized } } } : s;
  });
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
  try {
    globalThis.localStorage?.removeItem(AT_KEY);
  } catch {
    // Nothing kept.
  }
}
