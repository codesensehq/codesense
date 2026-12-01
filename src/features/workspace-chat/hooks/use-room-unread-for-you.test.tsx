// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@/test-utils";

import { resetRoomUnreadForYou, useRoomUnreadForYou } from "./use-room-unread-for-you";

const rooms = vi.hoisted(() => vi.fn());
vi.mock("@/tauri/commands", () => ({ workspaceChatHumanRooms: rooms }));
const handlers = vi.hoisted(() => new Map<string, Set<() => void>>());
const unlistens = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: (event: string, _scope: string, handler: () => void) => {
    const set = handlers.get(event) ?? new Set();
    set.add(handler);
    handlers.set(event, set);
    return Promise.resolve(() => {
      unlistens.count += 1;
      set.delete(handler);
    });
  },
}));

const emit = (event: string) => act(() => handlers.get(event)?.forEach((h) => h()));

function Count({ workspace, label }: { workspace: string | null; label: string }) {
  return <span data-testid={label}>{useRoomUnreadForYou(workspace)}</span>;
}

beforeEach(() => {
  rooms.mockReset();
  handlers.clear();
  unlistens.count = 0;
  resetRoomUnreadForYou();
});
afterEach(() => resetRoomUnreadForYou());

it("reads every room once for all its readers and gives each workspace its own count", async () => {
  rooms.mockResolvedValue([
    { workspaceId: "w1", unread: 3, agents: 2 },
    { workspaceId: "w2", unread: 1, agents: 1 },
  ]);
  render(
    <>
      <Count workspace="w1" label="a" />
      <Count workspace="w1" label="b" />
      <Count workspace="w2" label="c" />
      <Count workspace={null} label="d" />
    </>,
  );
  await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("3"));
  expect(screen.getByTestId("b").textContent).toBe("3");
  expect(screen.getByTestId("c").textContent).toBe("1");
  expect(screen.getByTestId("d").textContent).toBe("0");
  expect(rooms).toHaveBeenCalledTimes(1);
});

it("re-reads when a post lands and when a room is read, so opening the room clears it", async () => {
  rooms.mockResolvedValue([{ workspaceId: "w1", unread: 2, agents: 1 }]);
  render(<Count workspace="w1" label="a" />);
  await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("2"));
  rooms.mockResolvedValue([{ workspaceId: "w1", unread: 4, agents: 1 }]);
  emit("codesense:workspace-chat-updated");
  await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("4"));
  rooms.mockResolvedValue([{ workspaceId: "w1", unread: 0, agents: 1 }]);
  emit("codesense:workspace-chat-viewed");
  await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("0"));
});

it("keeps its last counts when a read fails and stops listening when its last reader leaves", async () => {
  rooms.mockResolvedValueOnce([{ workspaceId: "w1", unread: 5, agents: 1 }]);
  const view = render(<Count workspace="w1" label="a" />);
  await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("5"));
  rooms.mockRejectedValueOnce(new Error("no store"));
  emit("codesense:workspace-chat-updated");
  await waitFor(() => expect(rooms).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId("a").textContent).toBe("5");
  view.unmount();
  await waitFor(() => expect(unlistens.count).toBe(2));
});
