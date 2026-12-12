// SPDX-License-Identifier: MIT
import { mcpNavLens } from "@/shared/lib/nav-lens";
import { useEffect } from "react";
import { isMainWindow } from "@/shared/lib/current-window";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import {
  cliChromeOf,
  cliChromeState,
  type TabState,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { applyCliChromePatch, invalidCliChromePatchFields } from "@/shared/stores/cli-chrome";
import {
  coerceRightPaneLayout,
  reconcileLayoutToBuiltins,
} from "@/features/shell/right-pane/right-pane-layout";
import { logger } from "@/shared/lib/logger";
import { useOrgStore } from "@/shared/stores/org-store";
import { parseTeamKey } from "@/shared/lib/team-key";
import {
  currentPrivateAuthorityEpoch,
  onPrivateAuthorityRetired,
} from "@/shared/lib/private-terminal-authority";
import { ensureTeamMachines } from "@/features/machines/stores/machines-store";
import { resolveTerminalTilePlacement, terminalLayoutMemberSnapshots } from "@/tauri/commands";
import { placeOpenedTerminalInTile } from "@/features/viewer/lib/tile-new-shell";
import { withoutNavFollow } from "@/features/viewer/lib/nav-follow";
import { openFileInTiles } from "@/features/viewer/lib/tile-key-actions";
import { terminalTileKeyOf } from "@/features/viewer/lib/session-of-agent-key";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { LayoutActor } from "@/shared/tiling/layout-undo";
import { isRightSlot } from "@/features/viewer/lib/terminal-column";
import { setRightAreaOpen } from "@/features/shell/lib/right-area";
import { getErrorMessage } from "@/shared/lib/error-message";
import { clientBootId } from "@/shared/lib/terminal-layout";
import {
  CANVAS_APPLIED_EVENT,
  type CanvasAppliedPayload,
  REMOTE_TERMINAL_REVEAL_EVENT,
  type RemoteTerminalRevealPayload,
} from "@/tauri/events";
import { openAppliedCanvas } from "@/features/viewer/lib/open-applied-canvas";
import { revealKeepingPanes } from "@/features/viewer/lib/reveal-keeps-panes";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { machineWorkspace } from "@/features/machines/stores/machine-projection-selectors";
import { keepWorkspaceClosedInApp } from "@/features/viewer/lib/story-workspace-app";
import { type RetiredWorkspace, retiredWorkspaceIds } from "./retired-workspace";
import { asAgent } from "@/shared/lib/unasked-focus";

/** The tab an MCP reveal names, revalidated against the authorized projection:
 *  its session id, or `null` when the evidence no longer holds. Never grants
 *  runtime authority. */
function revealedRemoteTab(payload: RemoteTerminalRevealPayload): string | null {
  const { outcome, teamKey, workspaceId, privateAuthorityEpoch } = payload;
  if (
    !privateAuthorityEpoch ||
    currentPrivateAuthorityEpoch() !== privateAuthorityEpoch ||
    !outcome.headed ||
    !["opened", "alreadyLive"].includes(outcome.status) ||
    !outcome.target ||
    outcome.target.member.slot !== "remote" ||
    outcome.workspaceId !== workspaceId ||
    !outcome.handle ||
    !outcome.requestId
  )
    return null;
  const workspace = useViewerStore
    .getState()
    .workspaces[teamKey]?.find((row) => row.id === workspaceId);
  if (!workspace) return null;
  const key = workspaceKey(teamKey, workspace);
  if (key !== outcome.workspaceKey) return null;
  const tab = machineWorkspace(teamKey, outcome.target, key)?.tabs.find(
    (row) => row.session === outcome.target?.session,
  );
  if (
    !tab ||
    tab.state.kind === "exited" ||
    tab.tags.remoteHandle !== outcome.handle ||
    tab.tags.remoteRequestId !== outcome.requestId
  )
    return null;
  return tab.session;
}

/** Keys that MCP is allowed to write into the viewer store. Terminal tabs are
 *  not viewer state: their hosts own them (`open_terminal_tab` opens one).
 *
 *  T.6: `selectedRepoPath` removed — MCP clients that previously wrote
 *  it should retarget to a future `switchWorkspace` write-path. */
const ALLOWED_MCP_KEYS = new Set([
  "activeTab",
  "openTabs",
  "drillPaths",
  "navLens",
  "navCollapsed",
  // D39: the CLI's chrome, one value for every team, merged field by field (see
  // `applyCliChromePatch`).
  "cliChrome",
  "rightPaneOpen",
  "rightPaneRatio",
  // SW-RP-1: whole structured layout (sections sent whole — deep_merge replaces
  // arrays wholesale, so partial section patches are not supported).
  "rightPaneLayout",
  "settings",
  // An agent's DrillDoc post: the doc to open per team, whether the person asked to be taken to
  // it, and the posting session to open it beside. Only `post_agent_message` emits them;
  // `set_viewer_state` refuses them.
  "openDoc",
  "openDocFocus",
  "openDocBeside",
]);

/** Who an agent's DrillDoc open is, for its layout undo step. */
export const AGENT_DOC_OPENER: LayoutActor = { kind: "agent", id: "post_agent_message" };

/**
 * Opens an agent's DrillDoc as a person's open of the file does, nothing else lost: as a tile tab
 * with tiles on, else as one more viewer tab. It takes focus only when the person asked to be
 * taken to it (`focus`) and holds the keyboard nowhere else (`asAgent`); otherwise it takes none,
 * moves no panel and starts no workspace. With `beside`, the posting session, it opens beside the
 * tile holding that session's terminal, as Open to the side does; with no such tile on screen it
 * opens as without.
 */
function openAgentDoc(teamKey: string, path: string, focus: boolean, beside: string | null): void {
  // Unasked, it never joins the Foreman's workspace, nor brings another on screen for it, and a
  // workspace it joins keeps the tab it shows.
  const by = AGENT_DOC_OPENER;
  const onScreenOnly = !focus;
  const besideKey = beside
    ? terminalTileKeyOf(beside, useInboxSessionsStore.getState().sessions)
    : undefined;
  const open = () =>
    openFileInTiles(teamKey, path, undefined, { focus, by, onScreenOnly, besideKey });
  // Asked or not, it is the agent's open: focus moves only where the keyboard is free. Unasked,
  // what it adds is no focus of the person's, so the nav stays where it is.
  // Posted beside its own tile, the agent's tile is known: from there the move is the person's.
  asAgent(() => {
    if (focus ? open() : withoutNavFollow(open)) return;
    useViewerStore
      .getState()
      .openStoryDocForTeam(teamKey, path, { keepLayout: !focus, by, onScreenOnly });
  }, besideKey ?? null);
}

/**
 * Listens for MCP state updates emitted from the Rust backend
 * and applies them directly to the Zustand viewer store.
 * This is the reverse of pushViewerState() — Rust writes state
 * back to the frontend via a single generic event.
 *
 * No feedback loop guard needed: pushViewerState() is a one-way
 * Tauri invoke command that stores data in Rust memory without
 * emitting any events back. The flow terminates naturally:
 * MCP set_viewer_state -> emit -> setState -> persistState -> pushViewerState -> STOP
 */
export function useMcpActions() {
  useEffect(() => {
    if (!isMainWindow()) return;
    const unlisten = listenScoped<{
      teamKey: string;
      workspaceId: string;
      before?: string;
      after?: string;
    }>("mcp:reorder-workspace", "main-only", ({ payload }) => {
      const { teamKey, workspaceId, before, after } = payload;
      useViewerStore
        .getState()
        .reorderWorkspace(
          teamKey,
          workspaceId,
          before !== undefined ? { before } : { after: after! },
        );
    });
    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!isMainWindow()) return;
    // With tiles on, an agent's `open_terminal_tab` asks where its new terminal goes: a tab of a
    // tile, as + New tab's Terminal row puts one. The answer always goes back, placed or not.
    const unlisten = listenScoped<{
      requestId: string;
      teamKey: string;
      sessionId: string;
      /** False for a hidden or background launch: added behind, taking no focus. */
      focus?: boolean;
    }>("mcp:place-terminal-in-tile", "main-only", ({ payload }) => {
      const { requestId, teamKey, sessionId, focus } = payload;
      void placeOpenedTerminalInTile(teamKey, sessionId, { focus: focus !== false })
        .catch((e) => ({ placed: false, reason: getErrorMessage(e) }))
        .then((placement) => resolveTerminalTilePlacement(requestId, placement))
        .catch((e) => logger.warn("mcp", `terminal tile placement reply: ${getErrorMessage(e)}`));
    });
    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!isMainWindow()) return;
    let live = true;
    let generation = 0;
    let activating = false;
    const supersede = () => {
      if (activating) return;
      generation++;
    };
    document.addEventListener("pointerdown", supersede, true);
    document.addEventListener("keydown", supersede, true);
    const stopAuthority = onPrivateAuthorityRetired(supersede);
    const stopOrg = useOrgStore.subscribe((next, previous) => {
      if (
        next.activeOrgSlug !== previous.activeOrgSlug ||
        next.activeTeamName !== previous.activeTeamName
      )
        supersede();
    });
    const stopWorkspace = useViewerStore.subscribe((next, previous) => {
      if (next.activeWorkspace !== previous.activeWorkspace) supersede();
    });
    const unlisten = listenScoped<RemoteTerminalRevealPayload>(
      REMOTE_TERMINAL_REVEAL_EVENT,
      "main-only",
      ({ payload }) => {
        if (
          !live ||
          !payload.outcome.headed ||
          !["opened", "alreadyLive"].includes(payload.outcome.status) ||
          !payload.privateAuthorityEpoch ||
          payload.privateAuthorityEpoch !== currentPrivateAuthorityEpoch()
        )
          return;
        supersede();
        const captured = generation;
        const isCurrent = () =>
          live &&
          captured === generation &&
          payload.privateAuthorityEpoch === currentPrivateAuthorityEpoch();
        const { orgSlug, teamName } = parseTeamKey(payload.teamKey);
        const accessible = () =>
          useOrgStore
            .getState()
            .orgs.some(
              (org) => org.slug === orgSlug && org.teams.some((team) => team.name === teamName),
            ) &&
          useViewerStore
            .getState()
            .workspaces[payload.teamKey]?.some((workspace) => workspace.id === payload.workspaceId);
        if (!accessible()) return;
        void Promise.all([
          // A machine saved moments ago may land in a read slower than the
          // usual wait; the reveal holds for it rather than missing it.
          ensureTeamMachines(payload.teamKey, payload.outcome.target?.member.machineId),
          terminalLayoutMemberSnapshots(clientBootId()),
        ])
          .then(([loaded, replies]) => {
            if (!loaded || !isCurrent() || !accessible()) return;
            useViewerStore.getState().applyLayout({ kind: "snapshot", replies });
            if (!isCurrent() || !revealedRemoteTab(payload)) return;
            // A reveal the user did not click switches or opens no team: it focuses the workspace and
            // its tab in that team's memory, and opens no pane or moves no workspace (in the active
            // team, a hidden bottom pane is offered instead).
            activating = true;
            try {
              if (!accessible()) return;
              asAgent(() =>
                useViewerStore.getState().switchWorkspace(payload.teamKey, payload.workspaceId),
              );
              revealKeepingPanes(payload.teamKey, payload.workspaceId, undefined, { move: false });
            } finally {
              activating = false;
            }
            const session = revealedRemoteTab(payload);
            if (!isCurrent() || !session) return;
            useViewerStore
              .getState()
              .setActiveTerminalTab(payload.teamKey, session, payload.workspaceId);
          })
          .catch((error: unknown) =>
            logger.warn("mcp", `Remote terminal reveal unavailable: ${String(error)}`),
          );
      },
    );
    return () => {
      live = false;
      supersede();
      stopAuthority();
      stopOrg();
      stopWorkspace();
      document.removeEventListener("pointerdown", supersede, true);
      document.removeEventListener("keydown", supersede, true);
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!isMainWindow()) return;
    const unlisten = listenScoped<Record<string, unknown>>(
      "mcp:set-viewer-state",
      "main-only",
      (event) => {
        logger.debug("mcp", "set-viewer-state received");
        // Filter to only allowed viewer state keys
        const filtered: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.payload)) {
          // The right's visibility goes through the one writer the UI's toggles use: the right
          // pane or the bar, or under the right slot the right area's, which moves focus with it.
          if (key === "rightPaneOpen") {
            if (typeof value !== "boolean")
              logger.warn("mcp", "Dropped rightPaneOpen: not a boolean");
            else if (isRightSlot(useViewerStore.getState())) setRightAreaOpen(value);
            else useViewerStore.getState().setRightPaneOpen(value);
          } else if (ALLOWED_MCP_KEYS.has(key)) {
            filtered[key] = value;
          } else {
            logger.warn("mcp", `Dropped unsupported viewer state key: ${key}`);
          }
        }
        if (filtered.navLens && typeof filtered.navLens === "object") {
          for (const [teamKey, value] of Object.entries(filtered.navLens)) {
            const patch = mcpNavLens(value);
            if (patch) {
              useViewerStore.getState().setNavLens(teamKey, patch);
              useViewerStore.getState().setNavCollapsed(teamKey, false);
            }
          }
          delete filtered.navLens;
        }
        const focusDoc = filtered.openDocFocus === true;
        delete filtered.openDocFocus;
        const besideDoc =
          typeof filtered.openDocBeside === "string" && filtered.openDocBeside
            ? filtered.openDocBeside
            : null;
        delete filtered.openDocBeside;
        if (filtered.openDoc && typeof filtered.openDoc === "object") {
          for (const [teamKey, path] of Object.entries(filtered.openDoc)) {
            if (typeof path === "string" && path) openAgentDoc(teamKey, path, focusDoc, besideDoc);
          }
        }
        delete filtered.openDoc;
        if (filtered.navCollapsed && typeof filtered.navCollapsed === "object") {
          for (const [teamKey, collapsed] of Object.entries(filtered.navCollapsed)) {
            if (typeof collapsed === "boolean")
              useViewerStore.getState().setNavCollapsed(teamKey, collapsed);
          }
          delete filtered.navCollapsed;
        }
        // SW-RP-1: rightPaneLayout is the one structured key an agent can write —
        // coerce it (the renderer assumes a well-formed shape). A malformed layout
        // is dropped rather than crashing RightPaneStack on the next render.
        // Reconcile to the built-ins like the load path, so an MCP write can't
        // restore a retired or unregistered panel's section.
        if ("rightPaneLayout" in filtered) {
          const coerced = coerceRightPaneLayout(filtered.rightPaneLayout);
          if (coerced) filtered.rightPaneLayout = reconcileLayoutToBuiltins(coerced);
          else delete filtered.rightPaneLayout;
        }
        // The agent decides the CLI's layout and visibility: its write is honoured as asked,
        // keeping the pairing `setLayoutMode` keeps. It may leave full screen or fold the CLI.
        if ("cliChrome" in filtered) {
          const invalid = invalidCliChromePatchFields(filtered.cliChrome);
          if (invalid.length) {
            logger.warn("mcp", `Dropped invalid cliChrome fields: ${invalid.join(", ")}`);
          }
          const current = cliChromeOf(useViewerStore.getState());
          const chrome = applyCliChromePatch(current, filtered.cliChrome);
          if (JSON.stringify(chrome) === JSON.stringify(current)) {
            logger.warn("mcp", "cliChrome patch changed no fields (invalid or already applied)");
          }
          delete filtered.cliChrome;
          Object.assign(filtered, cliChromeState(chrome));
        }
        // Tabs apply per team, as the backend mirror merges them: `openTabs` replaces only the
        // teams it names, and each `activeTab` entry is a tab click (`setActiveTab`). The backend
        // refused the patch before this if an entry names no open tab, or tiles are on.
        if (filtered.openTabs && typeof filtered.openTabs === "object") {
          const openTabs = filtered.openTabs as Record<string, TabState[]>;
          useViewerStore.setState((s) => ({ openTabs: { ...s.openTabs, ...openTabs } }));
        }
        delete filtered.openTabs;
        if (filtered.activeTab && typeof filtered.activeTab === "object") {
          for (const [teamKey, path] of Object.entries(filtered.activeTab)) {
            if (typeof path === "string" && path)
              useViewerStore.getState().setActiveTab(teamKey, null, path);
          }
        }
        delete filtered.activeTab;
        if (filtered.settings && typeof filtered.settings === "object") {
          filtered.settings = { ...useViewerStore.getState().settings, ...filtered.settings };
        }
        if (Object.keys(filtered).length > 0) useViewerStore.setState(filtered);
        // The backend mirror merged the whole patch, so a save also pushes the real state back
        // over a value dropped here.
        useViewerStore.getState().persistState();
      },
    );

    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!isMainWindow()) return;
    const unlisten = listenScoped<CanvasAppliedPayload>(
      CANVAS_APPLIED_EVENT,
      "main-only",
      (event) => {
        if (typeof event.payload?.path === "string") openAppliedCanvas(event.payload.path);
      },
    );
    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!isMainWindow()) return;
    // close_workspace dropped the row from the saved state; drop this copy too, or
    // the next save writes it back and the pill returns.
    const unlisten = listenScoped<RetiredWorkspace>(
      "mcp:workspace-retired",
      "main-only",
      (event) => {
        const store = useViewerStore.getState();
        const { open, minimized } = retiredWorkspaceIds(store, event.payload);
        if (open.length === 0 && minimized.length === 0) return;
        const { teamKey } = event.payload;
        // Its sessions already ended; these remove the rows and anything still attached.
        // The backend retired the row whatever its kind, so the renderer's
        // user-closable guard does not apply (a root is minted again as usual).
        for (const id of open) {
          store.closeWorkspace(teamKey, id, { killTerminals: true, bypassRootGuard: true });
        }
        for (const id of minimized) store.killTerminalsForSoftClosedWorkspace(teamKey, id);
        useViewerStore.getState().persistState();
      },
    );

    // close_workspace {keepSessions:true}: the row closes and its sessions keep running.
    const unlistenKept = listenScoped<RetiredWorkspace>(
      "mcp:workspace-close-keep",
      "main-only",
      (event) => void keepWorkspaceClosedInApp(event.payload),
    );

    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
      unlistenKept.then(safeUnlisten).catch(() => {});
    };
  }, []);
}
