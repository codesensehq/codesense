// SPDX-License-Identifier: MIT
/**
 * An agent chat's thread key holds while its role read churns: a busy agent's re-reads can come
 * back without the role's sessions for a moment, and a key that flipped to the handle and back
 * swapped the composer's draft under the person's typing, so keys typed fast were lost.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen } from "@/test-utils";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));

import { Composer } from "../components/composer";
import {
  InboxViewProvider,
  clearInboxDrafts,
  type InboxView,
} from "../components/inbox-view-context";
import { HUMAN, buildDirectory } from "../model";
import { useChatThread } from "./use-agent-chat";

const ROLE = [{ sessionId: "sess-1" }];
const NONE: { sessionId: string }[] = [];

const view: InboxView = {
  me: HUMAN,
  dir: buildDirectory([], []),
  messages: [],
  roles: [],
  held: [],
  drafts: "chat-thread-test",
  fallbackTeam: { org: "acme", team: "widgets" },
  source: "live",
  replyTo: () => {},
  goTo: () => {},
};

/** The agent chat's composer, keyed as `useAgentChat` keys it. */
function Chat({ roleSessions }: { roleSessions: readonly { sessionId: string }[] }) {
  const { threadKey } = useChatThread("sess-1", roleSessions, "worker");
  return (
    <InboxViewProvider value={view}>
      <Composer defaultTo="worker" scope={threadKey} quick />
    </InboxViewProvider>
  );
}

describe("an agent chat's thread", () => {
  it("keeps its key and anchor while a re-read comes back without the role's sessions", () => {
    // A successor's chat opens on its predecessor's: the role's first session is its anchor.
    const { result, rerender } = renderHook(
      ({ roles }) => useChatThread("sess-2", roles, "worker"),
      { initialProps: { roles: [{ sessionId: "sess-1" }] as readonly { sessionId: string }[] } },
    );
    expect(result.current).toEqual({ anchor: "sess-1", threadKey: "sess-1" });
    rerender({ roles: NONE });
    expect(result.current).toEqual({ anchor: "sess-1", threadKey: "sess-1" });
    rerender({ roles: [{ sessionId: "sess-1" }, { sessionId: "sess-2" }] });
    expect(result.current).toEqual({ anchor: "sess-1", threadKey: "sess-1" });
  });

  it("is the handle's for a chat that never had a role chain", () => {
    const { result } = renderHook(() => useChatThread("sess-1", NONE, "worker"));
    expect(result.current.threadKey).toBe("worker");
  });

  it("loses no keys typed fast while the agent's re-reads churn", () => {
    clearInboxDrafts();
    const { rerender } = render(<Chat roleSessions={ROLE} />);
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    box.focus();
    const typed = "type fast while it works";
    let text = "";
    for (const [i, key] of [...typed].entries()) {
      text += key;
      fireEvent.change(box, { target: { value: text } });
      // About every other key, a busy agent's re-read lands, now and then without its sessions.
      if (i % 2 === 0) rerender(<Chat roleSessions={i % 4 === 0 ? NONE : ROLE} />);
      text = box.value;
    }
    expect(box.value).toBe(typed);
  });
});
