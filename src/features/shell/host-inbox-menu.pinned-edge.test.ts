// SPDX-License-Identifier: MIT
/**
 * The list row's conversation menu with the tiles flag on, as the pinned Inbox opens it from a
 * row's ⋯: Go to ‹sender› first, then Open thread and Mark as read, then Reply and Archive. On the
 * 14:02 sample day's merge card from the 418 story lead. The message menu keeps today's labels.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SAMPLE_DAY } from "@/app/mock/sample-day";
import { buildInboxMenu } from "./host-inbox-menu";
import type { HostMenuItem, HostMenuRequest } from "./host-menu-context";

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("@/features/agents/stores/role-editor-store", () => ({ openRoleEditor: vi.fn() }));

const card = SAMPLE_DAY.inbox.find((c) => c.messageId === 9101)!;
const team = { org: card.org, team: card.team };
const message = {
  messageId: card.messageId,
  from: card.from,
  fromName: card.fromName,
  to: "human",
  toHuman: true,
  text: card.text,
  unread: !card.read,
  conversation: card.from,
  contentType: "markdown",
  createdAtMs: card.createdAtMs,
};
const session = { handle: card.from, displayName: "418 story lead", state: "running" };

const notify = vi.fn();
const run = vi.fn();
let sessions: Array<Record<string, unknown>> = [session];

function request(row: Record<string, unknown>, page = true): HostMenuRequest {
  return {
    type: "inbox",
    row,
    team,
    teamKey: `${team.org}:${team.team}`,
    frame: document.createElement("iframe"),
    origin: "http://frame.test",
    anchorRect: { x: 0, y: 0, width: 0, height: 0 },
    run,
    page: { enabled: () => page, notify, run },
  };
}
const conversation = () => ({
  kind: "conversation",
  key: card.from,
  conversations: [{ with: card.from, team }],
});
/** The menu as rows: each label, a separator as `—`. */
const rows = (items: HostMenuItem[] | undefined) =>
  items?.map((item) => (item.separator ? "—" : item.label));

beforeEach(() => {
  flag.on = true;
  sessions = [session];
  notify.mockReset();
  run.mockReset();
  run.mockImplementation(async (verb) =>
    verb === "inbox"
      ? { messages: [message], hasMore: false }
      : verb === "sessions"
        ? sessions
        : { marked: 1 },
  );
});

describe("the conversation menu with the tiles flag on", () => {
  it("leads with Go to ‹sender›, Open thread and Mark as read, then Reply and Archive", async () => {
    const menu = await buildInboxMenu(request(conversation()));
    expect(rows(menu?.items)).toEqual([
      "Go to 418 story lead",
      "Open thread",
      "Mark as read",
      "—",
      "Reply",
      "Archive",
    ]);
  });

  it("without the page's items is Go to ‹sender›, Mark as read, a separator and Archive", async () => {
    const menu = await buildInboxMenu(request(conversation(), false));
    expect(rows(menu?.items)).toEqual(["Go to 418 story lead", "Mark as read", "—", "Archive"]);
  });

  it("Go to ‹sender› goes to the sender's agent once the menu closes", async () => {
    const menu = await buildInboxMenu(request(conversation()));
    const go = await menu?.choose(menu.items[0].id);
    expect(run).not.toHaveBeenCalledWith("gotoAgent", expect.anything());
    if (go) go();
    expect(run).toHaveBeenLastCalledWith("gotoAgent", { agentId: card.from });
  });

  it("names Go to from the sender's session row", async () => {
    sessions = [{ ...session, displayName: "Story lead, 418" }];
    const menu = await buildInboxMenu(request(conversation()));
    expect(menu?.items[0].label).toBe("Go to Story lead, 418");
  });

  it("offers no Go to when the sender's session has ended: Open thread is first", async () => {
    sessions = [{ ...session, state: "exited" }];
    const menu = await buildInboxMenu(request(conversation()));
    expect(rows(menu?.items)).toEqual(["Open thread", "Mark as read", "—", "Reply", "Archive"]);
  });

  it("reads Mark as unread on a read conversation", async () => {
    run.mockImplementation(async (verb) =>
      verb === "inbox"
        ? { messages: [{ ...message, unread: false }], hasMore: false }
        : verb === "sessions"
          ? sessions
          : { marked: 1 },
    );
    const menu = await buildInboxMenu(request(conversation()));
    expect(rows(menu?.items)?.[2]).toBe("Mark as unread");
  });
});

describe("unchanged with the flag on", () => {
  it("the message menu keeps Go to session and Mark read", async () => {
    const menu = await buildInboxMenu(request({ kind: "message", messageId: card.messageId }));
    const labels = rows(menu?.items);
    expect(labels).toContain("Go to session");
    expect(labels).toContain("Mark read");
    expect(labels).not.toContain("Go to 418 story lead");
  });
});

describe("with the tiles flag off", () => {
  it("the conversation menu is today's", async () => {
    flag.on = false;
    const menu = await buildInboxMenu(request(conversation()));
    expect(rows(menu?.items)).toEqual([
      "Open",
      "Reply",
      "—",
      "Mark read",
      "Go to session",
      "—",
      "Archive",
    ]);
  });
});
