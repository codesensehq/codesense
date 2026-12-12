// SPDX-License-Identifier: MIT
import { createContext, useContext, useState } from "react";
import { Ico } from "./ico";
import { InboxRole } from "./inbox-role";
import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  ArrowUpRight,
  Check,
  List,
  MessageSquare,
  Reply,
  RotateCw,
  Terminal,
  type LucideIcon,
} from "lucide-react";

import { isLiveInboxMessage } from "@/features/weft/lib/live-inbox-message";
import { InboxMessageContent } from "@/features/weft/components/inbox-message-content";
import type { InboxLens } from "@/features/viewer/stores/agent-inbox-rail-store";
import { openTargetInTiles } from "@/features/viewer/lib/open-target-in-tiles";
import {
  QUICK_VIEW_TRIGGER_ATTR,
  closeQuickViewOf,
  peekFile,
} from "@/features/viewer/lib/quick-view-store";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";
import { sendTextToTerminal } from "@/shared/lib/send-to-terminal";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { isNotFound, openFromRemote } from "@/features/viewer/lib/remote-file-view";
import { join } from "@/shared/lib/path";
import { resolveOpenPath } from "@/shared/lib/resolve-open-path";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  bridgeOpenTargetUpstream,
  bridgeResolveOpenTarget,
  loadInboxMedia,
  readInboxMedia,
} from "@/tauri/commands";

import type { ConversationMessage } from "../api";
import {
  dotClass,
  initials,
  isLive,
  isRoleKey,
  labelOf,
  participant,
  replyToKey,
  type ClaimBadge,
  type Directory,
} from "../model";
import { MessageMedia, type MediaLoader } from "./message-media";
import { isLoneEmoji } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-core.js";

/** A key that belongs to an IME composition in progress: ↵ there picks a candidate. */
export function isComposing(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

/**
 * Keyboard for a list row: ↑/↓ (and Home/End) move focus between the rows of the nearest
 * `[data-ibx-navscope]`, and Enter or Space activates a row that is not a native button.
 * Spread `navRow(activate)` onto the row; it marks the row and handles its keys.
 */
export function navRow(activate?: () => void) {
  return {
    "data-ibx-nav": "",
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return;
      const row = e.currentTarget;
      if ((e.key === "Enter" || e.key === " ") && activate && row.tagName !== "BUTTON") {
        e.preventDefault();
        activate();
        return;
      }
      const moves: Record<string, number> = {
        ArrowDown: 1,
        ArrowUp: -1,
        Home: -Infinity,
        End: Infinity,
      };
      const step = moves[e.key];
      if (step === undefined) return;
      const scope = row.closest("[data-ibx-navscope]") ?? row.parentElement;
      const rows = [...(scope?.querySelectorAll<HTMLElement>("[data-ibx-nav]") ?? [])];
      const i = rows.indexOf(row);
      const j = Math.max(
        0,
        Math.min(
          rows.length - 1,
          Number.isFinite(step) ? i + step : step < 0 ? 0 : rows.length - 1,
        ),
      );
      e.preventDefault();
      rows[j]?.focus();
      rows[j]?.scrollIntoView?.({ block: "nearest" });
    },
  };
}

/** The first read is in flight: say so, so the pane is never blank. */
export function InboxLoading({ what }: { what: string }) {
  return (
    <div className="ibx-empty ibx-loading" role="status" data-testid="ibx-loading">
      Loading {what}…
    </div>
  );
}

/** The first read failed: what failed, the backend's words, and a way to try again. */
export function ReadFailure({
  what,
  error,
  onRetry,
}: {
  what: string;
  error: string;
  onRetry?: () => void;
}) {
  return (
    <div className="ibx-empty" role="alert">
      <strong>Couldn’t read {what}</strong>
      <span className="ibx-err">{error}</span>
      {onRetry && (
        <button type="button" className="ibx-gobtn" data-testid="ibx-read-retry" onClick={onRetry}>
          <Ico icon={RotateCw} sm />
          Try again
        </button>
      )}
    </div>
  );
}

/** A refresh failed after an earlier read landed: keep that read on screen and say it is stale.
 *  `what` names what failed to refresh, in the words of the place it shows. */
export function StaleNotice({
  error,
  onRetry,
  what = "the inbox",
}: {
  error: string;
  onRetry: () => void;
  what?: string;
}) {
  return (
    <div className="ibx-stale" role="alert">
      <Ico icon={AlertTriangle} sm />
      <span className="tx" title={error}>
        Couldn’t refresh {what}: {error}. Showing the last read.
      </span>
      <button type="button" className="ibx-gobtn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export { Ico };

/**
 * The directory as it is now, for the one part of a message row that shows an agent's state, its
 * dot. The rows read a view kept while what they draw is unchanged, and the state is not part of
 * that, so the dot reads it from here: a state change redraws the dots, not the rows.
 */
export const LiveDirectory = createContext<Directory | null>(null);

function StateDot({ k, dir }: { k: string; dir: Directory }) {
  const live = useContext(LiveDirectory);
  return <span className={`ibx-dot st ${dotClass(participant(live ?? dir, k).state)}`} />;
}

/** A square initials avatar with a state dot; `#` for a role queue, the viewer's mark for the human.
 *  `liveDot`: the dot reads the state from [`LiveDirectory`] and not from `dir`. */
export function Avatar({
  k,
  dir,
  sm,
  team,
  liveDot = false,
}: {
  k: string;
  dir: Directory;
  sm?: boolean;
  team?: ConversationMessage["team"] | null;
  liveDot?: boolean;
}) {
  const size = sm ? " sm" : "";
  if (isRoleKey(k)) {
    return (
      <span className={`ibx-av role${size}`}>
        <InboxRole role={k.slice(1)} team={team} iconOnly size={sm ? 20 : 28} />
      </span>
    );
  }
  const p = participant(dir, k);
  if (p.kind === "human") {
    return (
      <span className={`ibx-av human${size}`} aria-hidden>
        {p.name === "you" ? "You".slice(0, sm ? 1 : 3) : initials(p.name)}
      </span>
    );
  }
  return (
    <span className={`ibx-av${size}`} style={{ background: p.color }} aria-hidden>
      {initials(p.name)}
      {liveDot ? (
        <StateDot k={k} dir={dir} />
      ) : (
        <span className={`ibx-dot st ${dotClass(p.state)}`} />
      )}
    </span>
  );
}

/** A small mono tag naming the remote machine a session runs on. */
export function MachineTag({ k, dir }: { k: string; dir: Directory }) {
  const machine = isRoleKey(k) ? null : participant(dir, k).machine;
  return machine ? <span className="ibx-mtag">{machine}</span> : null;
}

/** Why "Go to session" cannot act, or null when it can. */
export function goBlockedReason(k: string, dir: Directory): string | null {
  const p = participant(dir, k);
  if (p.kind === "human") return "That’s you";
  if (p.state === "offline") return "Machine offline, cannot open";
  if (!isLive(p)) return "Session exited, cannot open";
  return null;
}

/**
 * The row hover cluster: Reply and Go to session (disabled with its reason when it cannot),
 * plus Archive where the human reads their own mail.
 */
export function HoverActions({
  k,
  dir,
  onReply,
  onGo,
  onOpen,
  onArchive,
}: {
  k: string;
  dir: Directory;
  onReply: () => void;
  onGo: () => void;
  onOpen?: () => void;
  onArchive?: () => void;
}) {
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  if (isRoleKey(k)) {
    return (
      <div className="ibx-hov">
        <button
          type="button"
          title="Open queue"
          aria-label={`Open ${k}`}
          onClick={stop(onOpen ?? onReply)}
        >
          <Ico icon={Reply} sm />
        </button>
      </div>
    );
  }
  const blocked = goBlockedReason(k, dir);
  const name = participant(dir, k).name;
  return (
    <div className="ibx-hov">
      <button type="button" title="Reply" aria-label={`Reply to ${name}`} onClick={stop(onReply)}>
        <Ico icon={Reply} sm />
      </button>
      <button
        type="button"
        className="go"
        title={blocked ?? `Go to ${name}`}
        aria-label={blocked ? `Go to ${name}: ${blocked}` : `Go to ${name}`}
        aria-disabled={blocked ? true : undefined}
        onClick={stop(() => {
          if (!blocked) onGo();
        })}
      >
        <Ico icon={ArrowUpRight} sm />
      </button>
      {onArchive && (
        <button
          type="button"
          title="Archive"
          aria-label={`Archive ${name}'s message`}
          onClick={stop(onArchive)}
        >
          <Ico icon={Archive} sm />
        </button>
      )}
    </div>
  );
}

/** "Go to session", disabled with its reason when the session cannot be opened. */
export function GoButton({
  k,
  dir,
  onGo,
  label,
}: {
  k: string;
  dir: Directory;
  onGo: () => void;
  label?: string;
}) {
  const blocked = goBlockedReason(k, dir);
  return (
    <button
      type="button"
      className="ibx-gobtn"
      title={blocked ?? label ?? "Go to session"}
      aria-disabled={blocked ? true : undefined}
      onClick={() => {
        if (!blocked) onGo();
      }}
    >
      <Ico icon={ArrowUpRight} sm />
      <span className="lbl">{label ?? "Go to session"}</span>
    </button>
  );
}

/**
 * A message body: terminal-typed text verbatim, anything else through the shared renderer.
 * A message with an image shows it under its text, which renders as a markdown caption
 * whatever its content type, and a message naming a file ends with its Open chip, as the
 * Inbox pane shows them.
 * `liveDashboards`: where the human reads their own conversations (the docked panel and the
 * rollup's conversation), an agent's HTML to the human is a live dashboard whose buttons and
 * forms answer it, as the old conversation view rendered it. Everywhere else (a tab's inbox,
 * an agent's page, Mailspool, Wire) it stays sanitized static HTML, so its scripts run in one
 * place, not once per surface showing it.
 */
export function MessageBody({
  m,
  liveDashboards = false,
}: {
  m: ConversationMessage;
  liveDashboards?: boolean;
}) {
  if (m.via === "terminal") return <>{m.text}</>;
  const live =
    liveDashboards && !m.toRole && isLiveInboxMessage(m)
      ? { team: m.team, messageId: m.id, sender: m.from }
      : null;
  const capTarget =
    m.onClick?.type === "goto-agent" && m.onClick.agent_id.endsWith("#cap")
      ? m.onClick.agent_id.slice(0, -4)
      : null;
  const media = m.attachments?.[0];
  const pictures = m.attachments ?? [];
  return (
    <>
      {!media ? (
        // One to three emoji alone read as a reaction: large, with no bubble (inbox.css).
        m.contentType !== "html" && isLoneEmoji(m.text) ? (
          <div className="ibx-lone">
            <InboxMessageContent text={m.text} contentType={m.contentType} live={live} />
          </div>
        ) : (
          <InboxMessageContent text={m.text} contentType={m.contentType} live={live} />
        )
      ) : (
        m.text.trim() && <InboxMessageContent text={m.text} contentType="markdown" />
      )}
      {pictures.map((a, i) => (
        <MessageMedia
          key={`${i}:${a.sha256 ?? a.alt}`}
          a={a}
          loader={inboxMediaLoader(m)}
          sender={{ name: m.fromName, atMs: m.createdAtMs }}
        />
      ))}
      {capTarget && (
        <button
          type="button"
          className="mt-2 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() =>
            void import("@/features/agents/agents-virtual-tab").then(({ openAgentCap }) =>
              openAgentCap(capTarget),
            )
          }
        >
          Review spend cap
        </button>
      )}
      <OpenFileChip m={m} />
    </>
  );
}

/** The inbox's loader for message `m`'s image: read and load it by team and message id. */
export function inboxMediaLoader(m: ConversationMessage): MediaLoader {
  const { org, team } = m.team;
  return {
    read: (sha256) => readInboxMedia({ org, team }, m.id, sha256),
    load: () => loadInboxMedia(m.team, m.id),
    teamLabel: team,
  };
}

/** The file a message names (its primary file, else its open-file click) as a chip. With tiles
 *  on, a click peeks at it in the quick view, and ↵, a double click or ⌘-click opens it as a tile
 *  at once; with tiles off it opens in a viewer tab. ⌥-click puts its path in the active session's
 *  prompt. The path is resolved inside the message's team, as the Inbox
 *  pane's chip resolves it, and opened as the person's own open (it may switch team). */
export function OpenFileChip({ m }: { m: ConversationMessage }) {
  const [error, setError] = useState<string | null>(null);
  const file = m.primaryFile || (m.onClick?.type === "open-file" ? m.onClick.path : null);
  if (!file) return null;
  // A click (or Space) peeks; ↵, a double click or ⌘-click goes there; ⌥-click puts the file's
  // path in the active session's prompt, as the nav's rows do.
  const open = (how: "peek" | "go" | "insert") => {
    const direct = how === "go";
    setError(null);
    const { org, team } = m.team;
    const known = useOrgStore
      .getState()
      .orgs.find((o) => o.slug === org && o.teams.some((t) => t.name === team));
    if (!known) {
      setError("unavailable: unknown synced team");
      return;
    }
    const page = join(pathToTeamContentDirSync(known.org_root, team), "inbox.html");
    resolveOpenPath(file, (path) => bridgeResolveOpenTarget(page, path, team))
      .then(async ({ target, hash }) => {
        if (how === "insert") {
          sendTextToTerminal(target.path);
          return;
        }
        if (!direct && (await tilesEnabled())) {
          peekFile({ ...target, ...(hash ? { hash } : {}) });
          return;
        }
        // With tiles on, the file opens in the tiles on screen, another team's too.
        if (openTargetInTiles(target, { preview: !direct, ...(hash ? { hash } : {}) })) {
          closeQuickViewOf(target);
          return;
        }
        openFileInTeam(target, hash ? { hash } : {});
      })
      .catch(async (e: unknown) => {
        // On the team's remote but not on this Mac yet: shown from there, read-only (D74).
        if (!isNotFound(e)) throw e;
        await openFromRemote(file, (path) => bridgeOpenTargetUpstream(page, path, team));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <div className="ibx-files">
      <button
        type="button"
        className="ibx-chip"
        title={`Open ${file}`}
        {...{ [QUICK_VIEW_TRIGGER_ATTR]: "" }}
        onClick={(e) => open(e.altKey ? "insert" : hasMod(e) ? "go" : "peek")}
        onDoubleClick={() => open("go")}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
          e.preventDefault();
          open("go");
        }}
      >
        {file}
      </button>
      {error && (
        <span className="ibx-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** Whether `m` carries the "typed into terminal" marker. */
export const hasTypedVia = (m: ConversationMessage): boolean => m.via === "terminal";

/** Where replies to `m` go when its sender set a Reply-To other than itself, else null. */
export const repliesViaKey = (m: ConversationMessage): string | null => {
  const key = replyToKey(m);
  return key && key !== m.from ? key : null;
};

/** The dashed "typed into terminal" marker. */
export function TypedVia() {
  return (
    <span className="ibx-via" data-testid="ibx-typed-via">
      <Ico icon={Terminal} sm />
      typed into terminal
    </span>
  );
}

/** "Replies go to …" for a message whose Reply-To (`to`, from {@link repliesViaKey}) is not its
 *  sender; nothing when `to` is null. */
export function RepliesVia({
  to,
  dir,
  team,
}: {
  to: string | null;
  dir: Directory;
  team?: ConversationMessage["team"];
}) {
  if (!to) return null;
  return (
    <span
      className="ibx-via"
      data-testid="ibx-replies-go-to"
      title="Replies go here, not to the sender"
    >
      <Ico icon={Reply} sm />
      replies go to{" "}
      {isRoleKey(to) ? <InboxRole role={to.slice(1)} team={team} /> : labelOf(dir, to)}
    </span>
  );
}

/** A role message's claim state (`badge`, from `claimBadge`): queued (violet) or claimed (green). */
export function ClaimVia({ badge, hint }: { badge: ClaimBadge | null; hint?: string | null }) {
  if (!badge) return null;
  const cls = badge.kind === "claimed" ? "claimed" : badge.kind === "queued" ? "queued" : "";
  return (
    <span className={`ibx-via ${cls}`} data-testid="ibx-claim" title={hint ?? undefined}>
      <Ico icon={badge.kind === "claimed" ? Check : Reply} sm />
      {badge.label}
    </span>
  );
}

export const LENSES: { key: InboxLens; icon: LucideIcon; label: string }[] = [
  { key: "threads", icon: MessageSquare, label: "Threads" },
  { key: "spool", icon: List, label: "Mailspool" },
  { key: "wire", icon: ArrowRightLeft, label: "Wire" },
];

/** The segmented Threads | Mailspool | Wire switch. */
export function LensSwitch({
  lens,
  onChange,
  label,
}: {
  lens: InboxLens;
  onChange: (lens: InboxLens) => void;
  label: string;
}) {
  return (
    <div className="ibx-lens" role="group" aria-label={label}>
      {LENSES.map((l) => (
        <button
          key={l.key}
          type="button"
          aria-pressed={lens === l.key}
          title={l.label}
          onClick={() => onChange(l.key)}
        >
          <Ico icon={l.icon} sm />
          <span>{l.label}</span>
        </button>
      ))}
    </div>
  );
}
