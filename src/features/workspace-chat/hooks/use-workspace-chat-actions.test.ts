// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { useWorkspaceChatActions } from "./use-workspace-chat-actions";
import type { WorkspaceChatHandle } from "./use-workspace-chat";

const chat = { messages: [] } as unknown as WorkspaceChatHandle;
const media = {
  url: "https://media.giphy.com/media/g1/giphy.gif",
  alt: "Typing cat",
  provider: "giphy" as const,
  providerId: "g1",
};
const sent = () => invoke.mock.calls.find(([cmd]) => cmd === "workspace_chat_send")?.[1];

describe("useWorkspaceChatActions.send", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue({ messageId: 2, createdAtMs: 1, headId: 2 });
  });

  it("sends a GIF under the room's team, not the fallback team's key", async () => {
    // The key is the surface's fallback team, used for export; the GIF's team is the room's.
    const { result } = renderHook(() =>
      useWorkspaceChatActions("story:a", "Story A", "other:team", chat),
    );
    await act(() => result.current.send("", media, { org: "acme", team: "core" }));
    expect(sent()).toMatchObject({
      workspaceId: "story:a",
      text: "",
      media,
      team: { org: "acme", team: "core" },
    });
  });

  it("sends text alone with no media and no team", async () => {
    const { result } = renderHook(() =>
      useWorkspaceChatActions("story:a", "Story A", "acme:core", chat),
    );
    await act(() => result.current.send("hi"));
    expect(sent()).toMatchObject({ workspaceId: "story:a", text: "hi", media: null, team: null });
  });

  it("keeps the error and rethrows when the send fails", async () => {
    invoke.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() =>
      useWorkspaceChatActions("story:a", "Story A", "acme:core", chat),
    );
    await act(() =>
      expect(result.current.send("", media, { org: "acme", team: "core" })).rejects.toThrow(
        "offline",
      ),
    );
    expect(result.current.sendError).toBe("offline");
  });
});
