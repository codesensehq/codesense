// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { loading: vi.fn(() => "note"), dismiss: vi.fn() }),
}));
vi.mock("@/features/weft/lib/locate-agent", () => ({ locateAgentByAgentId: vi.fn() }));
const sendAsHuman = vi.hoisted(() => vi.fn());
vi.mock("./api", async (orig) => ({ ...(await orig<typeof import("./api")>()), sendAsHuman }));
const story = vi.hoisted(() => ({
  openFileInTiles: vi.fn((..._: unknown[]) => false),
  openFileInTeam: vi.fn(),
  resolveStoryPath: vi.fn(),
  resolveStoryUpstream: vi.fn(),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  openFileInTiles: story.openFileInTiles,
}));
vi.mock("@/features/viewer/lib/story-workspace-app", () => ({
  openStoryWorkspaceInApp: vi.fn(async () => false),
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: vi.fn(async () => true) }));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: story.openFileInTeam }));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  resolveStoryPath: story.resolveStoryPath,
  resolveStoryUpstream: story.resolveStoryUpstream,
}));

import { useRemoteFileView } from "@/features/viewer/lib/remote-file-view";
import { useOrgStore } from "@/shared/stores/org-store";
import { openStory, sendFromInbox, teamFor } from "./actions";
import { FX, fixtureMessages } from "./fixtures";
import { HUMAN, buildDirectory } from "./model";

describe("teamFor", () => {
  const A = { org: "o", team: "a" };
  const B = { org: "o", team: "b" };
  const FALLBACK = { org: "o", team: "active" };
  const [first, second] = fixtureMessages();
  // The human's latest message went to someone in team B.
  const messages = [
    { ...first!, team: A, from: FX.impl, to: HUMAN },
    { ...second!, team: B, from: HUMAN, to: FX.rev, toRole: null },
  ];

  it("files a message with a party where the latest message with it lives", () => {
    expect(teamFor(FX.impl, messages, FALLBACK)).toEqual(A);
    expect(teamFor(FX.rev, messages, FALLBACK)).toEqual(B);
    expect(teamFor(FX.qa, messages, FALLBACK)).toEqual(FALLBACK);
  });

  it("sends a note to yourself to the active team, not wherever you last wrote", () => {
    expect(teamFor(HUMAN, messages, FALLBACK)).toEqual(FALLBACK);
  });
});

describe("sendFromInbox", () => {
  const A = { org: "o", team: "a" };
  const B = { org: "o", team: "b" };
  const [first, second] = fixtureMessages();
  const messages = [
    { ...first!, team: A, from: FX.impl, to: HUMAN, toRole: null },
    { ...second!, team: B, from: HUMAN, to: null, toRole: "reviewer" },
  ];
  const send = (opts: Partial<Parameters<typeof sendFromInbox>[0]>) =>
    sendFromInbox({ to: FX.impl, text: "hi", messages, fallbackTeam: A, ...opts });

  it("files a reply in the team of the message it answers", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 1 });
    const answered = { ...first!, team: B, id: 42 };
    expect(await send({ inReplyTo: answered })).toBe(true);
    expect(sendAsHuman).toHaveBeenCalledWith(B, FX.impl, "hi", 42, null, null, null);
  });

  it("files a #role message where that queue's latest message lives", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 1 });
    expect(teamFor("#reviewer", messages, A)).toEqual(B);
    await send({ to: "#reviewer" });
    expect(sendAsHuman).toHaveBeenCalledWith(B, "#reviewer", "hi", null, null, null, null);
  });

  const GIF = {
    url: "https://media.giphy.com/g1.gif",
    alt: "Ship it",
    provider: "giphy" as const,
    providerId: "g1",
  };

  it("sends under the client id, and tells the id of the message it stored", async () => {
    sendAsHuman.mockResolvedValueOnce({ status: "sent", messageId: 77, clientId: "c-1" });
    const onStored = vi.fn();
    expect(await send({ clientId: "c-1", onStored })).toBe(true);
    expect(sendAsHuman).toHaveBeenLastCalledWith(A, FX.impl, "hi", null, null, "c-1", null);
    expect(onStored).toHaveBeenCalledWith(77);
  });

  it("sends a staged GIF with the text, and alone with no text", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 1 });
    expect(await send({ media: GIF })).toBe(true);
    expect(sendAsHuman).toHaveBeenLastCalledWith(A, FX.impl, "hi", null, GIF, null, null);
    expect(await send({ text: "  \n", media: GIF })).toBe(true);
    expect(sendAsHuman).toHaveBeenLastCalledWith(A, FX.impl, "", null, GIF, null, null);
  });

  it("sends a GIF in a reply with the message it answers", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 1 });
    const answered = { ...first!, team: B, id: 42 };
    expect(await send({ inReplyTo: answered, media: GIF })).toBe(true);
    expect(sendAsHuman).toHaveBeenLastCalledWith(B, FX.impl, "hi", 42, GIF, null, null);
  });

  it("sends staged images by their tokens, with the text or alone", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 5 });
    await send({ text: "look", imageTokens: ["tok-1"] });
    expect(sendAsHuman).toHaveBeenLastCalledWith(A, FX.impl, "look", null, null, null, ["tok-1"]);
    await send({ text: "", imageTokens: ["tok-2", "tok-3", "tok-4"] });
    expect(sendAsHuman).toHaveBeenLastCalledWith(A, FX.impl, "", null, null, null, [
      "tok-2",
      "tok-3",
      "tok-4",
    ]);
  });

  it("keeps the first line's indentation and drops only blank lines around the message", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 1 });
    await send({ text: "\n\n    indented();\n  - item\n\n" });
    expect(sendAsHuman).toHaveBeenCalledWith(
      A,
      FX.impl,
      "    indented();\n  - item",
      null,
      null,
      null,
      null,
    );
    sendAsHuman.mockClear();
    expect(await send({ text: "  \n \n" })).toBe(false);
    expect(sendAsHuman).not.toHaveBeenCalled();
  });

  it("reports a refused send as not sent, and tells the surface why, once: no toast as well", async () => {
    sendAsHuman.mockResolvedValue({ status: "invalid", message: "no such session" });
    const onFailed = vi.fn();
    vi.mocked(toast).mockClear();
    expect(await send({ onFailed })).toBe(false);
    expect(onFailed).toHaveBeenCalledWith("no such session", false);
    expect(toast).not.toHaveBeenCalled();
  });

  it("tells the surface a send that could not reach the backend can be tried again", async () => {
    sendAsHuman.mockRejectedValue(new Error("connection reset"));
    const onFailed = vi.fn();
    expect(await send({ onFailed })).toBe(false);
    expect(onFailed).toHaveBeenCalledWith("connection reset", true);
    // No team to send in is no better on a second try.
    onFailed.mockClear();
    expect(await send({ onFailed, fallbackTeam: null, to: FX.qa })).toBe(false);
    expect(onFailed).toHaveBeenCalledWith("no team to send it in", false);
  });

  it("says nothing on success: the chat's mark carries Queued and Delivered, for a role or an agent", async () => {
    sendAsHuman.mockResolvedValue({ status: "sent", messageId: 1 });
    vi.mocked(toast).mockClear();
    expect(await send({ to: "#reviewer" })).toBe(true);
    expect(await send({ to: FX.impl })).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });

  it("toasts a failure when no surface says it", async () => {
    sendAsHuman.mockRejectedValue(new Error("offline"));
    vi.mocked(toast).mockClear();
    expect(await send({})).toBe(false);
    expect(toast).toHaveBeenCalledExactlyOnceWith("Could not send: offline");
  });

  it("keeps the failure toasts: a refused send, and no team to send in", async () => {
    sendAsHuman.mockResolvedValue({ status: "refused", message: "not allowed" });
    vi.mocked(toast).mockClear();
    expect(await send({})).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Could not send: not allowed");
    expect(await send({ fallbackTeam: null, to: FX.qa })).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Open a team to send from the inbox.");
  });

  /** A roster row as the wire sends it: a remote one carries its machine id. */
  const offlineDir = (machine: string, machineId?: string) =>
    buildDirectory(
      [
        {
          handle: FX.impl,
          displayName: "impl",
          state: "offline",
          machine,
          ...(machineId ? { machineId } : {}),
          role: null,
          launchedBy: null,
          unread: 0,
          oldestUnreadAt: null,
        } as never,
      ],
      messages,
      {},
    );

  it("names This Mac by its label, never as a remote machine", () => {
    const dir = offlineDir("This Mac");
    expect(dir.get(FX.impl)).toMatchObject({ where: "local" });
    expect(dir.get(FX.impl)?.machine).toBeUndefined();
  });
});

describe("openStory, when the story's workspace did not open", () => {
  const path = "/orgs/o/a/content/stories/W-5.md";
  beforeEach(() => {
    story.openFileInTiles.mockReset().mockReturnValue(false);
    story.openFileInTeam.mockReset();
    story.resolveStoryPath.mockReset().mockResolvedValue({ storyFilePath: path, team: "a" });
    useOrgStore.setState({ activeOrgSlug: "o", activeTeamName: "a" });
  });

  it("opens the story's file in the main view, even with its team's tiles on screen", async () => {
    story.openFileInTiles.mockReturnValue(true);
    await openStory("W-5");
    expect(story.openFileInTiles).not.toHaveBeenCalled();
    expect(story.openFileInTeam).toHaveBeenCalledWith({ org: "o", team: "a", path });
  });

  it("opens a story in another team as today, switching to it", async () => {
    useOrgStore.setState({ activeTeamName: "b" });
    await openStory("W-5");
    expect(story.openFileInTiles).not.toHaveBeenCalled();
    expect(story.openFileInTeam).toHaveBeenCalledWith({ org: "o", team: "a", path });
  });
});

describe("openStory, for a story merged on the team's remote but not on this Mac yet", () => {
  const remote = {
    path: "/orgs/o/a/content/stories/W-9.md",
    org: "o",
    team: "a",
    contentRoot: "/orgs/o/a/content",
    branch: "origin/main",
    text: "# W-9",
  };
  beforeEach(() => {
    story.openFileInTeam.mockReset();
    story.resolveStoryUpstream.mockReset();
    story.resolveStoryPath
      .mockReset()
      .mockRejectedValue(new Error("unavailable: no managed story with id 'W-9'"));
    useOrgStore.setState({ activeOrgSlug: "o", activeTeamName: "a" });
    useRemoteFileView.setState({ file: null });
    vi.mocked(toast).mockClear();
  });

  it("shows it read-only from the remote and opens nothing on disk", async () => {
    story.resolveStoryUpstream.mockResolvedValue(remote);
    await openStory("W-9");
    expect(story.resolveStoryUpstream).toHaveBeenCalledWith("W-9");
    expect(useRemoteFileView.getState().file).toEqual(remote);
    expect(story.openFileInTeam).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("says it could not open it when the remote lacks it too", async () => {
    story.resolveStoryUpstream.mockRejectedValue(
      new Error("unavailable: no managed story with id 'W-9'"),
    );
    await openStory("W-9");
    expect(useRemoteFileView.getState().file).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      "Could not open W-9: unavailable: no managed story with id 'W-9'",
    );
  });

  it("never asks the remote about any other failure", async () => {
    story.resolveStoryPath.mockRejectedValue(new Error("unavailable: ambiguous story id 'W-9'"));
    await openStory("W-9");
    expect(story.resolveStoryUpstream).not.toHaveBeenCalled();
  });
});
