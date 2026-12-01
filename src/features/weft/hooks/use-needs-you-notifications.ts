// SPDX-License-Identifier: MIT
import { useEffect } from "react";

import { useWindowTeams } from "@/features/shell/lib/inbox-waiting";
import { revealSlot } from "@/features/shell/slots/reveal-slot";
import {
  reportNeedsYouMail,
  setNeedsYouMailUnread,
  type NeedsYouMailRow,
} from "@/features/viewer/lib/attention-alerts-controller";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { agentReadInbox, type InboxMessageRow, type InboxTeam } from "@/tauri/commands";
import { AGENT_INBOX_CHANGED_EVENT } from "@/tauri/events";

/**
 * SW-WA-E11 — pure de-dup core (AC-5). Given the ids the operator has already been
 * notified about and the current rows, return the rows that are genuinely
 * NEW (not yet notified) plus the next seen-set. Idempotent on the item id: a
 * re-render or store refresh that re-delivers the same rows yields no new rows.
 *
 * The next seen-set is rebuilt from the CURRENT rows (not accumulated) so a row that
 * leaves (read or archived) is forgotten — if the same id later returns, it
 * re-notifies (a genuinely new arrival), never suppressed by a stale memory.
 */
export function selectNewNeedsYou<K, T extends { id: K }>(
  seen: ReadonlySet<K>,
  rows: readonly T[],
): { newRows: T[]; nextSeen: Set<K> } {
  const nextSeen = new Set<K>();
  const newRows: T[] = [];
  for (const row of rows) {
    nextSeen.add(row.id);
    if (!seen.has(row.id)) newRows.push(row);
  }
  return { newRows, nextSeen };
}

/** One unread needs-you message to the person, named across teams. */
interface NeedsYouMail {
  id: string;
  team: InboxTeam;
  message: InboxMessageRow;
}

/** What a message to the person asks of them: unread, not archived, kind `needs-you`. */
function needsYou(m: InboxMessageRow): boolean {
  return m.toHuman && m.unread && !m.archivedAtMs && m.kind === "needs-you";
}

/** The unread needs-you mail to the person in each of `teams`, by team. The read marks
 *  nothing read. A team whose read fails is left out. */
async function readNeedsYouMail(
  teams: readonly InboxTeam[],
  read: typeof agentReadInbox = agentReadInbox,
): Promise<Map<string, NeedsYouMail[]>> {
  const out = new Map<string, NeedsYouMail[]>();
  await Promise.all(
    teams.map(async (team) => {
      const key = `${team.org}/${team.team}`;
      try {
        const { messages } = await read(team, { scope: "to-human", kind: "needs-you" });
        out.set(
          key,
          messages.filter(needsYou).map((message) => ({
            id: `${key}#${message.messageId}`,
            team,
            message,
          })),
        );
      } catch {
        // Not readable now: the next change reads it again.
      }
    }),
  );
  return out;
}

/** The words a notification says for a message: its sender, and its summary or else
 *  its first line. */
function mailWords(m: InboxMessageRow): { from: string; summary: string } {
  const firstLine =
    m.text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return { from: m.fromName?.trim() || "An agent", summary: m.summary?.trim() || firstLine };
}

/** Open a message's Inbox thread. */
function openThread({ team, message }: NeedsYouMail): void {
  revealSlot("right-pane", {
    surface: "inbox",
    intent: {
      ...(message.conversation ? { conversation: message.conversation } : {}),
      org: team.org,
      team: team.team,
      messageId: message.messageId,
      focusComposer: false,
    },
  });
}

/** Open the Inbox, for a notification that names several messages. */
function openInbox(): void {
  revealSlot("right-pane", { surface: "inbox", intent: { focusComposer: false } });
}

/** Whether needs-you mail may notify at all: the master switch and the mail switch. */
function useMailNotifies(): boolean {
  return useViewerStore(
    (s) => s.settings?.osNotifications !== false && s.settings?.needsYouMailNotifications !== false,
  );
}

/**
 * Report each needs-you message to the person that arrives to the app's one "needs you"
 * stream ({@link reportNeedsYouMail}), which raises the OS notification only while the
 * window is unfocused, throttled together with the terminal agents' alerts; clicking it
 * opens the message's Inbox thread (several: the Inbox). Mounted once at app root;
 * re-reads the inbox on every inbox change (in main only, so one window notifies), one
 * read at a time: changes during a read run one more read after it.
 *
 * Reads nothing while either switch is off; turning them back on starts afresh. A team's
 * first good read is the baseline: mail already unread then never notifies. A team whose
 * read fails keeps its last good read. De-duped one-per-arrival on the message via
 * {@link selectNewNeedsYou}. Reads only: nothing is marked read.
 */
export function useNeedsYouNotifications(): void {
  const teams = useWindowTeams();
  const on = useMailNotifies();
  useEffect(() => {
    if (!on) return;
    let live = true;
    let inFlight = false;
    let dirty = false;
    let seen = new Set<string>();
    /** Each team's last good read; a team is baselined once it has one. */
    const last = new Map<string, NeedsYouMail[]>();
    const readOnce = async () => {
      const byTeam = await readNeedsYouMail(teams);
      if (!live) return;
      for (const [key, mail] of byTeam) {
        if (!last.has(key)) for (const r of mail) seen.add(r.id);
        last.set(key, mail);
      }
      const rows = [...last.values()].flat();
      setNeedsYouMailUnread(rows.map((r) => r.id));
      const { newRows, nextSeen } = selectNewNeedsYou(seen, rows);
      seen = nextSeen;
      if (newRows.length === 0) return;
      reportNeedsYouMail(
        newRows.map(
          (r): NeedsYouMailRow => ({
            id: r.id,
            ...mailWords(r.message),
            open: () => openThread(r),
          }),
        ),
        openInbox,
      );
    };
    const reread = async () => {
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      try {
        do {
          dirty = false;
          await readOnce();
        } while (dirty && live);
      } finally {
        inFlight = false;
      }
    };
    void reread();
    // No event bus (a plain browser, a test): the read still happens once.
    const sub = listenScoped(AGENT_INBOX_CHANGED_EVENT, "main-only", () => void reread()).catch(
      () => () => {},
    );
    return () => {
      live = false;
      void sub.then(safeUnlisten).catch(() => {});
    };
  }, [teams, on]);
}
