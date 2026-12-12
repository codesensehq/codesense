// SPDX-License-Identifier: MIT

import { formatSessionHandle } from "@/features/viewer/lib/agent-row-presentation";
import { activateAndFocus, currentActivationGeneration } from "@/features/viewer/lib/focus-cascade";
import {
  getNeedsYouState,
  type NeedsYouKind,
  type NeedsYouState,
  selectNeedsYouKind,
  selectSessionsNeedingYou,
} from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { revealKeepingPanes } from "@/features/viewer/lib/reveal-keeps-panes";
import { showAgent } from "@/features/viewer/lib/show-agent";
import {
  switchContext,
  canSwitchContext,
  currentContextEntry,
  currentContextNavigationRevision,
  beginContextNavigation,
} from "@/features/viewer/lib/context-switch";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { cliHostRoot } from "./cli-host";
import { focusTileKey, FOCUS_TILE_ATTR } from "./focus-indicator";
import { focusTileFrame, focusTileQuestionBanner } from "@/features/viewer/lib/tile-question-focus";
import { labelSessionsNeedingYou, safeLabel } from "@/features/weft/hooks/use-sessions-needing-you";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  selectActiveTerminalTab,
  selectHiddenTabLocation,
  selectSessionHome,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import {
  type AgentAlert,
  type AlertItem,
  type MailAlert,
  type NeedsYouAlert,
  composeNotification,
  entryKey,
  planAlerts,
} from "./attention-alerts";
import { type OsAttention, tauriOsAttention } from "./os-attention";

/**
 * Drives the dock badge and the OS notification from the live stores (plus the
 * person's needs-you Inbox mail, via {@link reportNeedsYouMail}), as ONE stream:
 *  - the badge is the count of sessions needing you, updated focused or not and
 *    cleared at zero;
 *  - a new entry while the window is unfocused may raise one notification;
 *    entries within `burstMs` collapse into one summary, notifications are at
 *    least `cooldownMs` apart, and one entry does not notify again within
 *    `renotifyFloorMs` unless the user has been back in between;
 *  - a new entry while the window is focused raises nothing: the app shows it;
 *  - nothing fires with the setting off.
 *
 * The rule. Only three things notify: needs-you mail to the person (while
 * `needsYouMailNotifications` is on), an Ask from any session, and a permission
 * prompt in a session the person opened ({@link isPersonOpenedSession}). A
 * permission prompt whose roster row has not landed is held for the next flush,
 * for at most `holdMs`. Everything else (a crash, an error, a block, a finished
 * or idle agent) stays in the app and never enters a batch. The master switch,
 * `osNotifications`, gates all three. A denied entry never uses up the cooldown.
 *
 * Landing. The desktop notification plugin reports no click, but clicking a
 * notification activates the app. So the return lands the user on the
 * notification's tab only when it looks like that click: focus came back within
 * `landWindowMs` of the notification being posted, no pointer went down in the
 * window around the focus (a click into the app is the user choosing where to
 * go), and no dialog, palette, popover or menu is open. Any other return moves
 * nothing. A landing brings the window forward, and never puts keyboard focus in a terminal or on an answer: it
 * selects the tab — switching team or restoring a Hidden tab if needed — and
 * parks focus on its tile frame (a question's banner container, for a
 * question), so keys typed on the way back reach no agent. An agent with no tab
 * is shown the way the Agents pane shows it (adopted into a tab, or its run
 * output), else the Agents pane opens. Mail opens its Inbox thread.
 *
 * Which sessions need you is the shared needs-you list, plus every live agent on the
 * roster that needs you but has no tab in the layout (an agent on another
 * machine, a closed workspace), each session once. Both read the agents' own
 * `signal_done` outcomes, as the Agents pane does.
 */

export const BURST_MS = 1500;
export const COOLDOWN_MS = 10_000;
export const RENOTIFY_FLOOR_MS = 60_000;
export const LAND_WINDOW_MS = 8_000;
export const POINTER_GRACE_MS = 150;
/** How long a permission prompt waits for its roster row before it is dropped. */
export const HOLD_MS = 30_000;
export interface AttentionAlertsOptions {
  os?: OsAttention;
  burstMs?: number;
  cooldownMs?: number;
  renotifyFloorMs?: number;
  landWindowMs?: number;
  holdMs?: number;
  now?: () => number;
}

/** The session states the rule can let through; no other state is batched. */
const NOTIFYING: ReadonlySet<NeedsYouKind> = new Set(["question", "permission"]);

function activeTeamKey(): string | null {
  const { activeOrgSlug, activeTeamName } = useOrgStore.getState();
  return activeOrgSlug !== null ? buildTeamKey(activeOrgSlug, activeTeamName) : null;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** A dialog, command palette, popover or menu is open: the user is mid-task. */
export function isOverlayOpen(): boolean {
  if (typeof document === "undefined") return false;
  const open = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [cmdk-root]',
  );
  for (const el of open) {
    if (typeof el.checkVisibility !== "function" || el.checkVisibility()) return true;
  }
  return false;
}

/** Where `sessionId`'s tab is now (it may have moved since the notification). */
function locate(sessionId: string): {
  teamKey: string;
  workspaceId: string;
  tabId: string;
  hidden: boolean;
} | null {
  const s = useViewerStore.getState();
  const home = selectSessionHome(s, sessionId);
  if (!home) return null;
  return {
    teamKey: home.teamKey,
    workspaceId: home.workspaceId,
    tabId: home.tab.id,
    hidden: selectHiddenTabLocation(s, sessionId) !== undefined,
  };
}

/**
 * Land the user on a tab that needs them: bring the window forward, enter its
 * team, bring back its tile (minimized) or the tab itself (Hidden), and select
 * it (which also pulls it out of tab overflow). Keyboard focus parks on the
 * tile frame — for a question, on its banner container when one is showing —
 * never in the terminal or on an answer, so nothing typed reaches the agent.
 */
export async function routeToAttention(
  target: { sessionId: string; kind: NeedsYouKind },
  os: OsAttention = tauriOsAttention,
): Promise<boolean> {
  const entryRevision = beginContextNavigation();
  const entryTeam = getActiveTeamKey();
  const entryActivation = currentActivationGeneration(entryTeam);
  await os.bringWindowForward();
  if (
    currentContextNavigationRevision() !== entryRevision ||
    getActiveTeamKey() !== entryTeam ||
    currentActivationGeneration(entryTeam) !== entryActivation
  )
    return true;
  const where = locate(target.sessionId);
  if (!where) return false;
  const { teamKey, workspaceId, tabId } = where;
  if (!canSwitchContext(teamKey)) return false;
  const origin = currentContextEntry();
  const v = useViewerStore.getState();
  if (where.hidden) {
    v.restoreHiddenTerminalTab(teamKey, workspaceId, tabId);
  }
  const changed = switchContext({ teamKey, workspaceId, tabId }, "agent", origin);
  // A same-place selection is a successful no-op; a refused cross-team switch is not.
  if ((!changed && origin?.teamKey !== teamKey) || getActiveTeamKey() !== teamKey) return false;
  revealKeepingPanes(teamKey, workspaceId);
  // No terminal intent: supersede any pending terminal focus, then park once
  // the selection has rendered.
  activateAndFocus({ teamKey, workspaceId, focus: "preserve-focus" });
  const revision = currentContextNavigationRevision();
  const activation = currentActivationGeneration(teamKey);
  const activeTeam = getActiveTeamKey();
  await nextFrame();
  await nextFrame();
  // The landing succeeded; a newer navigation owns focus now. Returning true
  // also prevents the caller from falling back to Show and undoing that choice.
  if (
    getActiveTeamKey() !== activeTeam ||
    currentContextNavigationRevision() !== revision ||
    currentActivationGeneration(teamKey) !== activation
  )
    return true;
  const frame = cliHostRoot()?.querySelector<HTMLElement>(
    `[${FOCUS_TILE_ATTR}="${CSS.escape(focusTileKey(activeTeam, workspaceId))}"]`,
  );
  if (!frame) return true;
  if (
    target.kind === "question" &&
    selectActiveTerminalTab(useViewerStore.getState(), teamKey, workspaceId) === tabId &&
    focusTileQuestionBanner(workspaceId, frame)
  )
    return true;
  focusTileFrame(workspaceId, frame);
  return true;
}

/** A needs-you message to the person, as the Inbox notifier reports it. */
export type NeedsYouMailRow = Omit<MailAlert, "kind" | "openInbox">;

interface Controller {
  reportMail(rows: readonly NeedsYouMailRow[], openInbox: () => void): void;
  setMailUnread(ids: Iterable<string>): void;
}

let active: Controller | null = null;

/**
 * New needs-you mail to the person: it joins the one notification stream (same
 * focus gate, burst, cooldown and landing). `openInbox` opens the Inbox, for a
 * notification that names several messages.
 */
export function reportNeedsYouMail(rows: readonly NeedsYouMailRow[], openInbox: () => void): void {
  active?.reportMail(rows, openInbox);
}

/** The ids of the needs-you mail still unread: a message read elsewhere stops
 *  being notified or landed on. Set before reporting new mail. */
export function setNeedsYouMailUnread(ids: Iterable<string>): void {
  active?.setMailUnread(ids);
}

/** The question an Ask waits on (the only detail a notification shows). */
function withDetail<T extends NeedsYouAlert>(row: T): T {
  if (row.kind !== "question") return row;
  const asks = Object.values(useManagedSessionStore.getState().pendingAsks)
    .filter((a) => a.sessionId === row.sessionId)
    .sort((a, b) => a.correlationId.localeCompare(b.correlationId, undefined, { numeric: true }));
  return asks[0] ? { ...row, detail: asks[0].question } : row;
}

/** The agent's name, from its roster row; never a raw workspace id. */
function agentName(row: AgentSessionRow): string {
  return safeLabel(row.displayName) ?? safeLabel(formatSessionHandle(row.handle)) ?? "An agent";
}

/**
 * The live agents on the roster that need you but are not in `listed` (the
 * sessions with a tab), each once: an agent on another machine that only the
 * Agents pane lists, a closed workspace's agent, another team's agent. Same
 * definition of needs-you as a tab ({@link selectNeedsYouKind}).
 */
export function selectTablessAgentsNeedingYou(
  state: NeedsYouState,
  roster: readonly AgentSessionRow[] | null,
  listed: ReadonlySet<string>,
): AgentAlert[] {
  const out: AgentAlert[] = [];
  const seenIds = new Set(listed);
  for (const row of roster ?? []) {
    const sid = row.sessionId;
    if (!row.alive || !sid || seenIds.has(sid)) continue;
    const kind = selectNeedsYouKind(state, sid);
    if (kind === null) continue;
    seenIds.add(sid);
    out.push({
      kind,
      sessionId: sid,
      label: agentName(row),
      agent: row,
    });
  }
  return out;
}

/** Where the user goes for an agent with no tab Show could open: the Agents pane. */
function openAgentsPane(): void {
  const team = activeTeamKey();
  if (!team) return;
  const v = useViewerStore.getState();
  // The pane lists every agent: this only makes sure the team is shown and the pane is open.
  v.setAgentsPaneTeamHidden(team, false);
  v.setWorkspacePanelCollapsed(false);
}

function rosterRowOf(sessionId: string): AgentSessionRow | undefined {
  return useAgentListProjectionStore.getState().sessions?.find((r) => r.sessionId === sessionId);
}

/** Land on a session's tab ({@link routeToAttention}); one with no tab is shown
 *  the way the Agents pane shows it, else the Agents pane opens. */
async function landOnSession(item: NeedsYouAlert, os: OsAttention): Promise<void> {
  if (await routeToAttention(item, os)) return;
  const row = ("agent" in item ? item.agent : undefined) ?? rosterRowOf(item.sessionId);
  if (!row) return;
  const out = await showAgent(row);
  if ("notShown" in out) openAgentsPane();
}

/**
 * A session the person opened (from the app, a dashboard, or by hand in a tab), not
 * one an agent launched, a reactor dispatched, or one running in the background:
 * the only sessions whose permission prompt may notify.
 */
export function isPersonOpenedSession(row: AgentSessionRow): boolean {
  return !row.launchedBy && !row.provenance && !row.backgrounded;
}

/**
 * Whether a permission prompt in this session may notify. "hold" when the roster has
 * not loaded or the row has not landed yet, so the caller asks again on the next flush.
 */
function permissionVerdict(sessionId: string): "notify" | "deny" | "hold" {
  const row = rosterRowOf(sessionId);
  if (!row) return "hold";
  return isPersonOpenedSession(row) ? "notify" : "deny";
}

/** Start driving the badge and notifications. Returns the stop function. */
export function startAttentionAlerts(options: AttentionAlertsOptions = {}): () => void {
  const os = options.os ?? tauriOsAttention;
  const burstMs = options.burstMs ?? BURST_MS;
  const cooldownMs = options.cooldownMs ?? COOLDOWN_MS;
  const floorMs = options.renotifyFloorMs ?? RENOTIFY_FLOOR_MS;
  const landWindowMs = options.landWindowMs ?? LAND_WINDOW_MS;
  const holdMs = options.holdMs ?? HOLD_MS;
  const now = options.now ?? Date.now;

  let focused = true;
  let known = new Set<string>();
  /** The needs-you list, labelled: what the badge counts. */
  let current: NeedsYouAlert[] = [];
  let badge = -1;
  const batch = new Map<string, AlertItem>();
  /** When each held entry was first held. */
  const heldSince = new Map<string, number>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFiredAt = -Infinity;
  /** When each entry last notified; cleared once the user is back. */
  const notifiedAt = new Map<string, number>();
  /** The last notification's landing target and when it was posted. */
  let posted: { item: AlertItem; at: number } | null = null;
  let mailUnread = new Set<string>();
  let landTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerDownAt = -Infinity;
  let stopped = false;
  let queued = false;
  /** What already needed you at start, and on the roster's first load, is not news. */
  let primed = false;
  let rosterLoaded = false;

  const settings = () => useViewerStore.getState().settings;
  const enabled = () => settings()?.osNotifications !== false;
  const mailEnabled = () => settings()?.needsYouMailNotifications !== false;
  /** Everything that notifies needs a person, so any sound mode but "off" sounds. */
  const withSound = () => (settings()?.notificationSound ?? "off") !== "off";

  /** The one rule: whether an entry notifies, is denied, or waits for its roster row. */
  const verdict = (item: AlertItem): "notify" | "deny" | "hold" => {
    if (item.kind === "mail") return mailEnabled() ? "notify" : "deny";
    if (item.kind === "question") return "notify";
    if (item.kind === "permission") return permissionVerdict(item.sessionId);
    return "deny";
  };

  /** Still a valid landing target: the message is unread, the session still in that state. */
  const isLive = (item: AlertItem) => {
    if (item.kind === "mail") return mailUnread.has(item.id);
    return selectNeedsYouKind(getNeedsYouState(), item.sessionId) === item.kind;
  };

  const recentlyNotified = () => {
    const out = new Set<string>();
    for (const [key, at] of notifiedAt) if (now() - at < floorMs) out.add(key);
    return out;
  };

  const clearBatch = () => {
    batch.clear();
    heldSince.clear();
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = null;
  };

  const cancelLanding = () => {
    if (landTimer !== null) clearTimeout(landTimer);
    landTimer = null;
  };

  const flush = async () => {
    flushTimer = null;
    if (focused) {
      clearBatch();
      return;
    }
    // The rule runs before the cooldown: a denied entry is dropped without
    // spending it, and a held one stays in the batch for the next flush (until
    // it has waited `holdMs`).
    const at = now();
    const items: AlertItem[] = [];
    for (const [key, item] of batch) {
      let v = enabled() && isLive(item) ? verdict(item) : "deny";
      if (v === "hold") {
        const since = heldSince.get(key) ?? at;
        heldSince.set(key, since);
        if (at - since < holdMs) continue;
        v = "deny";
      }
      batch.delete(key);
      heldSince.delete(key);
      // Named as it is now: a tab may have been renamed or moved while it waited.
      if (v === "notify") items.push(item.kind === "mail" ? item : (latest(key) ?? item));
    }
    if (items.length === 0) return;
    lastFiredAt = at;
    for (const item of items) notifiedAt.set(entryKey(item), at);
    const { title, body } = composeNotification(items);
    const shown = await os.notify(title, body, withSound() ? { sound: true } : undefined);
    if (!shown || stopped || focused) return;
    // A session waiting on a prompt comes before a message, which keeps.
    const lead = items.find((i) => i.kind !== "mail") ?? items[0];
    const mail = items.filter((i) => i.kind === "mail").length;
    posted = {
      item: lead.kind === "mail" && mail > 1 ? { ...lead, open: lead.openInbox } : lead,
      at,
    };
  };

  const scheduleFlush = () => {
    if (flushTimer !== null) return;
    const delay = Math.max(burstMs, lastFiredAt + cooldownMs - now());
    flushTimer = setTimeout(() => void flush(), delay);
  };

  const land = async (item: AlertItem) => {
    if (item.kind !== "mail") return landOnSession(item, os);
    await os.bringWindowForward();
    item.open();
  };

  const latest = (key: string) => current.find((c) => entryKey(c) === key);

  // Every input the evaluation reads: when none moved (the viewer store changes
  // for many unrelated reasons), there is nothing to do.
  let lastInputs: unknown[] = [];
  const inputs = (): unknown[] => {
    const v = useViewerStore.getState();
    const o = useOrgStore.getState();
    return [
      focused,
      v.terminalLayout,
      v.aiStatusBySession,
      v.workspaces,
      v.softClosedWorkspaces,
      v.activeWorkspace,
      v.settings?.osNotifications,
      useAgentStateStore.getState(),
      useManagedSessionStore.getState().pendingAsks,
      useManagedSessionStore.getState().states,
      useAgentListProjectionStore.getState().sessions,
      o.activeOrgSlug,
      o.activeTeamName,
    ];
  };

  const evaluate = () => {
    queued = false;
    if (stopped) return;
    const next = inputs();
    if (next.length === lastInputs.length && next.every((x, i) => Object.is(x, lastInputs[i]))) {
      return;
    }
    lastInputs = next;
    const state = getNeedsYouState();
    const rows = selectSessionsNeedingYou(state, null);
    const roster = useAgentListProjectionStore.getState().sessions;
    const tabless = selectTablessAgentsNeedingYou(
      state,
      roster,
      new Set(rows.map((r) => r.sessionId)),
    );
    current = [...labelSessionsNeedingYou(useViewerStore.getState(), rows), ...tabless].map(
      withDetail,
    );

    if (current.length !== badge) {
      badge = current.length;
      os.setBadgeCount(badge);
    }

    if (!primed) {
      primed = true;
      known = new Set(current.map(entryKey));
    }
    if (roster !== null && !rosterLoaded) {
      rosterLoaded = true;
      for (const a of tabless) known.add(entryKey(a));
    }
    const plan = planAlerts(known, current, recentlyNotified());
    known = plan.known;
    // Focused, nothing fires: the app already shows what needs you.
    if (!focused) {
      for (const item of plan.fresh) if (NOTIFYING.has(item.kind)) batch.set(entryKey(item), item);
    }
    if (batch.size > 0) scheduleFlush();
  };

  const schedule = () => {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(() => evaluate());
  };

  const onFocus = (isFocused: boolean) => {
    if (stopped || isFocused === focused) return;
    focused = isFocused;
    if (!isFocused) {
      cancelLanding();
      schedule();
      return;
    }
    clearBatch();
    notifiedAt.clear(); // the user is back: an entry may notify again next time
    const returned = posted;
    posted = null;
    if (returned && isLive(returned.item)) {
      const focusAt = now();
      if (focusAt - returned.at <= landWindowMs) {
        // Wait out the click that may have brought focus back.
        landTimer = setTimeout(() => {
          landTimer = null;
          if (stopped || !focused || !isLive(returned.item)) return;
          const clickedIn = pointerDownAt >= focusAt - POINTER_GRACE_MS;
          if (!clickedIn && !isOverlayOpen()) void land(returned.item);
        }, POINTER_GRACE_MS);
      }
    }
    schedule();
  };

  const onPointerDown = () => {
    pointerDownAt = now();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pointerdown", onPointerDown, true);
  }

  const controller: Controller = {
    reportMail(rows, openInbox) {
      if (stopped || focused) return;
      const recent = recentlyNotified();
      for (const row of rows) {
        const item: MailAlert = { kind: "mail", ...row, openInbox };
        if (!recent.has(entryKey(item))) batch.set(entryKey(item), item);
      }
      if (batch.size > 0) scheduleFlush();
    },
    setMailUnread(ids) {
      mailUnread = new Set(ids);
    },
  };
  active = controller;

  const unsubs = [
    useViewerStore.subscribe(schedule),
    useAgentStateStore.subscribe(schedule),
    useManagedSessionStore.subscribe(schedule),
    useAgentListProjectionStore.subscribe(schedule),
    useOrgStore.subscribe(schedule),
    os.subscribeFocus(onFocus),
  ];
  evaluate();

  return () => {
    stopped = true;
    if (active === controller) active = null;
    clearBatch();
    cancelLanding();
    for (const u of unsubs) u();
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", onPointerDown, true);
    }
    os.setBadgeCount(0);
  };
}
