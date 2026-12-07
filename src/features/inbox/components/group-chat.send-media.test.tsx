// SPDX-License-Identifier: MIT
/**
 * A story chat's kept draft with a staged GIF: restored on remount, dropped when the room now
 * resolves to another team, and kept with its edited description when the send fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import type { InboxTeam } from "@/tauri/commands";

const { invoke, chatState } = vi.hoisted(() => ({
  invoke: vi.fn(),
  chatState: { archived: false },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@/features/workspace-chat/hooks/use-workspace-chat", () => ({
  useWorkspaceChat: () => ({
    messages: [],
    headId: 0,
    loading: false,
    error: null,
    archived: chatState.archived,
    reload: async () => {},
  }),
}));
vi.mock("@/features/workspace-chat/hooks/use-chat-human-view", () => ({
  useChatHumanView: () => null,
}));
vi.mock("@/shared/hooks/use-role-configs", () => ({
  useRoleConfigs: () => ({ roles: [], error: undefined, teamKey: "" }),
}));
vi.mock("../hooks/use-inbox-sessions", () => ({ useInboxSessions: () => [] }));

import { HUMAN } from "../model";
import type { GifAdapter } from "@/features/workspace-chat/lib/gif-act";
import { GroupChatPane } from "./group-chat";
import {
  clearInboxDrafts,
  inboxDrafts,
  InboxViewProvider,
  type DraftGif,
  type InboxView,
} from "./inbox-view-context";

const ROOM = "story:ABC-1";
const NS = "send-media";
const A: InboxTeam = { org: "acme", team: "core" };
const B: InboxTeam = { org: "beta", team: "web" };
const gif = (team: InboxTeam = A, alt = "Ship it"): DraftGif => ({
  provider: "giphy",
  id: "g1",
  url: "https://media.giphy.com/g1.gif",
  title: "Ship it",
  alt,
  previewData: null,
  width: 4,
  height: 3,
  team,
});
const adapter: GifAdapter = {
  act: async () => ({ status: "ok", provider: "giphy" }),
  uiState: () => ({ consent: { giphy: true } }),
  openSettings: () => {},
};
const view = {
  me: HUMAN,
  targets: [],
  dir: {},
  messages: [],
  roles: [],
  held: [],
  fallbackTeam: { org: "other", team: "fallback" },
  source: "live",
  drafts: NS,
  replyTo: () => {},
  goTo: () => {},
} as unknown as InboxView;

const paneTree = (team: InboxTeam) => (
  <InboxViewProvider value={view}>
    <GroupChatPane
      room={{ workspaceId: ROOM, sessions: [] }}
      team={team}
      gifAdapter={() => adapter}
    />
  </InboxViewProvider>
);
const pane = (team: InboxTeam) => render(paneTree(team));
const drafts = () => inboxDrafts(NS);
const key = () => [...drafts().drafts.keys()][0];
const sends = () => invoke.mock.calls.filter(([cmd]) => cmd === "workspace_chat_send");
const textarea = () => screen.getByLabelText("Compose message") as HTMLTextAreaElement;
const description = () => document.querySelector(".gs-desc");
const send = () => act(async () => fireEvent.click(screen.getByTestId("workspace-chat-send")));

/** Write a draft through the pane, so it is kept under the pane's own key. */
async function stageThroughPane(text: string, media: DraftGif) {
  const view = pane(media.team);
  fireEvent.change(textarea(), { target: { value: text } });
  const k = key();
  drafts().set(k, { ...drafts().get(k)!, media });
  act(() => drafts().announce(k));
  return view;
}

beforeEach(() => {
  chatState.archived = false;
  clearInboxDrafts();
  invoke.mockReset();
  invoke.mockResolvedValue({ messageId: 2, createdAtMs: 1, headId: 2 });
});
afterEach(() => clearInboxDrafts());

describe("a story chat draft with a GIF", () => {
  it("restores its text and stage on remount", async () => {
    (await stageThroughPane("look", gif())).unmount();
    pane(A);
    expect(textarea().value).toBe("look");
    expect(description()?.textContent).toBe("Ship it");
  });

  it("drops the stage, says why and sends nothing when the room now resolves to another team", async () => {
    (await stageThroughPane("look", gif(A))).unmount();
    pane(B);
    expect(description()).toBeNull();
    expect(textarea().value).toBe("look");
    expect(screen.getByText("This GIF was picked for another team. Pick it again.")).toBeTruthy();
    expect(drafts().get(key())?.media).toBeUndefined();
    expect(sends()).toHaveLength(0);
  });

  it("sends under the GIF's team, not the surface's fallback team", async () => {
    await stageThroughPane("look", gif());
    await send();
    expect(sends()).toHaveLength(1);
    expect(sends()[0][1]).toMatchObject({
      workspaceId: ROOM,
      text: "look",
      media: {
        url: "https://media.giphy.com/g1.gif",
        alt: "Ship it",
        provider: "giphy",
        providerId: "g1",
      },
      team: A,
    });
  });

  it("keeps the text and the GIF with its edited description when the send fails", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "workspace_chat_send") throw new Error("offline");
      return null;
    });
    await stageThroughPane("look", gif());
    fireEvent.click(document.querySelector(".gs-more")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit description" }));
    const field = document.querySelector<HTMLInputElement>(".gs-in")!;
    field.value = "A ship sails";
    fireEvent.keyDown(field, { key: "Enter" });
    await send();
    expect(sends()).toHaveLength(1);
    const error = document.querySelector(".wc-compose__error");
    expect(error).toHaveAttribute("role", "alert");
    expect(error).toHaveTextContent("offline");
    expect(textarea().value).toBe("look");
    expect(description()?.textContent).toBe("A ship sails");
    expect(drafts().get(key())?.media?.alt).toBe("A ship sails");
  });

  it("keeps the GIF when the room's team changes while a send is in flight and the send fails", async () => {
    let fail: (e: Error) => void = () => {};
    invoke.mockImplementation((cmd: string) =>
      cmd === "workspace_chat_send"
        ? new Promise((_, reject) => (fail = reject))
        : Promise.resolve(null),
    );
    const view = await stageThroughPane("look", gif(A));
    const sending = send();
    await act(async () => {});
    expect(sends()).toHaveLength(1);
    view.rerender(paneTree(B));
    await act(async () => fail(new Error("offline")));
    await sending;
    expect(textarea().value).toBe("look");
    expect(description()?.textContent).toBe("Ship it");
    expect(drafts().get(key())?.media?.team).toEqual(A);
    expect(screen.queryByText("This GIF was picked for another team. Pick it again.")).toBeNull();
  });

  it("an archived workspace shows the banner, with no composer, GIF button, picker or stage", async () => {
    (await stageThroughPane("look", gif())).unmount();
    chatState.archived = true;
    pane(A);
    expect(screen.getByText("Chat archived — read-only")).toBeInTheDocument();
    expect(screen.queryByTestId("workspace-chat-compose")).toBeNull();
    expect(screen.queryByTestId("workspace-chat-gif")).toBeNull();
    expect(document.querySelector(".cs-gif.gp")).toBeNull();
    expect(description()).toBeNull();
  });

  it("keeps a GIF-only draft", async () => {
    await stageThroughPane("look", gif());
    fireEvent.change(textarea(), { target: { value: "" } });
    expect(drafts().get(key())?.media?.id).toBe("g1");
    expect(description()).not.toBeNull();
  });
});
