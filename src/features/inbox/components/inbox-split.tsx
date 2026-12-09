// SPDX-License-Identifier: MIT
import { EndedComposer } from "@/features/viewer/components/agent-activity-row";
import { useRunningAgent } from "@/features/viewer/lib/hand-agents";
import {
  Activity,
  lazy,
  Suspense,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";

import { ChatOverlayExtrasContext } from "./chat-overlay-extras";
import type { ChatStory } from "./story-pin";

// The chat (markdown renderer, thread) loads only once some tab opens it.
const ChatOverlay = lazy(() => import("./chat-overlay").then((m) => ({ default: m.ChatOverlay })));

/** What the overlay's layout is read from before the tab has been measured (and where no
 *  layout exists at all). */
const UNMEASURED = { width: 640, height: 480 };

/**
 * A tab's body under its caption: the terminal and, once the tab has a chat, the agent's chat
 * overlay, which covers the whole tab while it is shown. The terminal keeps the same parent
 * element whether or not the chat shows, so opening it never remounts (or re-attaches) the
 * terminal; while the chat covers it the terminal is parked and takes no keys. Flipped to the
 * CLI, the chat stays mounted out of sight, so flipping back keeps its thread, scroll and draft.
 *
 * `shown`, when given, is what the tab shows in place of its chat state (an agent tile's view,
 * its override included). `chatSlot` sits in the chat above its conversation; `story` is pinned
 * first in it. An ended agent's chat shows its history, with Start a fresh session in its
 * composer's place.
 */
export function InboxSplit({
  tab,
  teamKey,
  visible = true,
  shown: shownView,
  chatSlot,
  story,
  children,
}: {
  tab: { id: string; sessionId: string };
  teamKey: string;
  visible?: boolean;
  shown?: boolean;
  chatSlot?: ReactNode;
  /** A story or epic workspace's story, pinned first in the chat. */
  story?: ChatStory;
  children: ReactNode;
}) {
  const runningAgent = useRunningAgent(tab.sessionId);
  const extras = useContext(ChatOverlayExtrasContext);
  const target = useAgentInboxRailStore((s) => s.bySession[tab.sessionId]);
  // A chat shown after its agent ended (its history) stands as a running agent's does.
  const afterEnd = !runningAgent && target?.ended === true;
  const live = runningAgent || afterEnd;
  const shown = shownView ?? target?.shown === true;
  const hasChat = !!target || shownView !== undefined;
  const ref = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!visible || !hasChat || !el) return;
    // Measured before the first paint, so a narrow tab never shows the wrong layout for a frame.
    const measure = ({ width, height }: { width: number; height: number }) =>
      setSplit((was) => (was.width === width && was.height === height ? was : { width, height }));
    measure(el.getBoundingClientRect());
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) measure(r);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasChat, visible]);
  const size = split.width > 0 ? split : UNMEASURED;
  const style: React.CSSProperties = { position: "absolute", inset: 0 };

  const covered = shown && live && visible;
  // A chat that showed once stays mounted while its pane is hidden (another tab in front, its
  // tile kept out of the tree): shown again, it has its thread, scroll and draft, and says Loading
  // for nothing. Hidden, it is out of sight and its effects stop, as the whole tile's do.
  const chatWanted = hasChat && (live || shown);
  const [chatKept, setChatKept] = useState(false);
  if (chatWanted && visible && !chatKept) setChatKept(true);
  if (!chatWanted && chatKept) setChatKept(false);
  const chatMounted = chatWanted && (visible || chatKept);

  return (
    // `flex-1 min-h-0`: under the caption it takes exactly the height left, never `h-full`
    // (that overflowed the tile by one caption height, see `paneBodyView`).
    <div
      ref={ref}
      className="ibx-split flex-1 min-h-0"
      data-testid={`inbox-split-${tab.id}`}
      data-session-id={tab.sessionId}
    >
      {/* Covered by the chat, the terminal takes no keys and no focus until the chat is hidden. */}
      <div className="ibx-split-term" inert={covered}>
        {children}
      </div>
      {/* Hidden behind the CLI, the chat keeps its layout box (`visibility`, not `display`, so
          its scroll position holds) and takes no keys, clicks or focus. A hidden chat whose CLI
          exited is unmounted: the tab is a plain shell, and only the person's choice is kept. */}
      {chatMounted && (
        <Activity mode={visible ? "visible" : "hidden"}>
          <div
            data-surface="canvas"
            hidden={!live}
            className={live ? "contents" : "hidden"}
            style={shown ? undefined : { visibility: "hidden" }}
            inert={!shown}
          >
            <Suspense fallback={<div className="ibx-ov" style={style} />}>
              <ChatOverlay
                tabId={tab.id}
                sessionId={tab.sessionId}
                teamKey={teamKey}
                composeRequest={target?.composeRequest ?? 0}
                size={size}
                visible={live && shown && visible}
                style={style}
                slot={chatSlot}
                // An agent tile's chat (it alone sets `shown`) has the Dev | Party rooms.
                rooms={shownView !== undefined}
                activity={extras?.activity ?? extras?.activityOf?.(tab.sessionId)}
                composerClosed={
                  afterEnd ? <EndedComposer sessionId={tab.sessionId} /> : extras?.composerClosed
                }
                story={story}
              />
            </Suspense>
          </div>
        </Activity>
      )}
    </div>
  );
}
