// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const sendFromInbox = vi.hoisted(() =>
  vi.fn(async (opts: { onStored?: (id: number) => void }) => {
    opts.onStored?.(42);
    return true;
  }),
);
vi.mock("./actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./actions")>()),
  sendFromInbox,
}));

import { resetPendingSends, usePendingSends } from "@/shared/lib/pending-sends";

import { chatPendingScope } from "./model";
import { sendAgentChat } from "./send-agent-chat";

const NOTHING_SEEN = { clientIds: new Set<string>(), messageIds: new Set<number>() };

afterEach(() => resetPendingSends());

it("a message sent from one surface is the same pending row, then the same stored id, in another", async () => {
  // Two surfaces of one agent's thread (its chat tab and its bubble) read the same key.
  const scope = chatPendingScope("sess-anchor");
  const tab = renderHook(() => usePendingSends(scope, NOTHING_SEEN));
  const bubble = renderHook(() => usePendingSends(scope, NOTHING_SEEN));
  const other = renderHook(() => usePendingSends(chatPendingScope("sess-other"), NOTHING_SEEN));
  act(() =>
    sendAgentChat({
      threadKey: "sess-anchor",
      to: "_worker/acme/default/dev",
      text: "Why this invoice?",
      messages: [],
      fallbackTeam: null,
    }),
  );
  expect(tab.result.current.map((p) => p.text)).toEqual(["Why this invoice?"]);
  expect(bubble.result.current).toEqual(tab.result.current);
  expect(other.result.current).toEqual([]);
  await waitFor(() => expect(tab.result.current[0]?.messageId).toBe(42));
  expect(bubble.result.current[0]?.messageId).toBe(42);
  expect(sendFromInbox).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "_worker/acme/default/dev",
      text: "Why this invoice?",
      clientId: tab.result.current[0]!.clientId,
    }),
  );
});
