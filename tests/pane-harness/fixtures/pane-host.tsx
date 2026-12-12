import "../../../src/index.css";
import React, { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { Inbox } from "lucide-react";
import { registerPanel } from "../../../src/features/shell/right-pane/panel-registry";
import { SCRATCH_PANEL_ID } from "../../../src/features/shell/right-pane/right-pane-layout";
import { useNativeSlot } from "../../../src/features/shell/slots/native-slot-context";
import { liveHub } from "../../../src/features/dashboard/lib/live-hub";
import { applyTheme } from "../../../src/themes/runtime";
import { HostMenuLayer } from "../../../src/features/shell/host-menu-layer";
import { VerbConfirmationProvider } from "../../../src/features/dashboard/components/verb-confirmation-provider";
import { SlotDashboardHost } from "../../../src/features/shell/slots/slot-dashboard-host";
import { FullscreenOverlayShell } from "../../../src/features/viewer/components/fullscreen-overlay-shell";
import { flushAll } from "../../../src/features/dashboard/lib/frame-lifecycle";
import { useOrgStore } from "../../../src/shared/stores/org-store";
import { useViewerStore } from "../../../src/shared/stores/viewer-store";
import { getActiveTeamKey } from "../../../src/shared/lib/team-key";
import { requestFrameFocus } from "../../../src/features/dashboard/lib/frame-lifecycle";
import {
  DOCK_FRAME_PANEL_ID,
  FILE_NAV_FRAME_PANEL_ID,
} from "../../../src/features/shell/slots/slot-registry";
import {
  paneEntryPrefsKey,
  readDashboardPrefs,
  updateDashboardPrefs,
} from "../../../src/features/dashboard/lib/dashboard-prefs";
import { fromTuples, toTuples } from "../../../src/features/workspace-chat/lib/emoji-prefs";
import { installFakeTauri } from "../../frame-security/fixtures/fake-tauri";
import {
  appActionTargets,
  runAppActionRequest,
  runAppSettingsChange,
} from "../../../src/shared/hooks/use-app-action-bridge";
import type { PaneHostFixtures, PaneTheme } from "../harness";

const fixtures: PaneHostFixtures | undefined = (window as any).paneFixtures;
const api = installFakeTauri(fixtures ?? {});
// A settings change reaches the one open tile the way the main window relays the engine's event.
api.appSettingsChanged = (settings: Record<string, unknown>) => {
  const [frameId] = appActionTargets();
  if (frameId) runAppSettingsChange({ frameIds: [frameId], settings });
};
if (fixtures?.activeTeam !== undefined) {
  useOrgStore.setState({
    activeOrgSlug: fixtures.activeTeam?.org ?? null,
    activeTeamName: fixtures.activeTeam?.team ?? null,
  });
  // The team's terminal, as fixture/dev has one: Esc from the pane returns to it.
  useViewerStore.setState((s) => ({
    activeWorkspace: { ...s.activeWorkspace, [getActiveTeamKey()]: "terminal" },
  }));
}

/** The app's own theme palette, plus any host CSS variables the fixture overrides;
 *  the real host reads them into the pane's `--cs-*` theme. */
function setTheme(theme: PaneTheme = { scheme: "dark" }) {
  const root = document.documentElement;
  applyTheme(theme.id ?? "codesense", theme.scheme);
  root.dataset.surface =
    fixtures?.slotId === "file-nav" || fixtures?.slotId === "dock" ? "sidebar" : "viewer";
  for (const [name, value] of Object.entries(theme.vars ?? {})) root.style.setProperty(name, value);
  liveHub.publishTheme(theme.id ?? "codesense", theme.scheme);
}
setTheme(fixtures?.theme);

/** The built-in a failed pane falls back to, showing the slot state it was given. */
function NativeSelection() {
  const slot = useNativeSlot();
  return (
    <output data-testid="native-selection">
      {String(slot?.state.conversation ?? slot?.intent?.conversation ?? "")}
    </output>
  );
}
registerPanel({
  id: SCRATCH_PANEL_ID,
  title: "Notes",
  icon: Inbox,
  render: () => <NativeSelection />,
});
if (fixtures?.ui)
  await liveHub.writeUi(`ui:${fixtures.slotId ?? "right-pane"}`, "all", fixtures.ui);

const prefsKey = () =>
  paneEntryPrefsKey({ panesDir: `/fixture/${fixtures!.id}`, fileName: fixtures!.file });

function Host() {
  const [visible, show] = useState(true);
  const [refreshKey, refresh] = useState(0);
  const [open, setOpen] = useState(true);
  const [overlay, maximize] = useState(false);
  const [intent, setIntent] = useState(fixtures?.intent);
  // Right-pane sections; the pane body lives in one stable container that moves between
  // them with appendChild, as the real right pane reparents a panel body.
  const [section, setSection] = useState<"a" | "b">("a");
  const sections = { a: useRef<HTMLDivElement>(null), b: useRef<HTMLDivElement>(null) };
  const body = useMemo(() => {
    const el = document.createElement("div");
    el.style.height = "100%";
    return el;
  }, []);
  React.useLayoutEffect(() => {
    const slot = sections[section].current;
    if (slot && body.parentElement !== slot) slot.appendChild(body);
  });
  React.useLayoutEffect(() => {
    api.control = {
      show,
      refresh: () => refresh((key) => key + 1),
      setOpen,
      maximize,
      flushAll,
      focus: () =>
        requestFrameFocus(
          fixtures?.slotId === "dock"
            ? DOCK_FRAME_PANEL_ID
            : fixtures?.slotId === "file-nav"
              ? FILE_NAV_FRAME_PANEL_ID
              : `harness:${fixtures?.id}`,
        ),
      setTeam: (org: string, team: string) =>
        useOrgStore.setState({ activeOrgSlug: org, activeTeamName: team }),
      layoutMode: () => useViewerStore.getState().layoutMode,
      // A foreground tile on the host's terminal, so the CLI has something to show: without
      // one the empty state hides a shown CLI by itself and a toggle test proves nothing.
      seedForegroundTile: (layoutMode: "shared" | "viewer") => {
        const teamKey = getActiveTeamKey();
        useViewerStore.setState({
          workspaces: { [teamKey]: [{ id: "terminal", kind: "story" } as never] },
          activeWorkspace: { [teamKey]: "terminal" },
          lastTerminalMode: "shared",
        });
        useViewerStore.getState().setLayoutMode(layoutMode);
      },
      reparent: async () => {
        await flushAll(300);
        setSection((current) => (current === "a" ? "b" : "a"));
      },
      setTheme,
      sendIntent: (next: Record<string, unknown>) => setIntent({ ...next }),
      // A view action, delivered the way the main window delivers the engine's `tile_act`, to
      // the one open tile; resolves with the answer the engine would get.
      act: async (action: string, args: Record<string, unknown>) => {
        const [frameId] = appActionTargets();
        if (!frameId) return { ok: false, error: "no open tile takes actions" };
        let answer: { ok: boolean; error: string | null } = { ok: false, error: "no answer" };
        await runAppActionRequest({ requestId: "harness", frameId, action, args }, async (_, ok, error) => {
          answer = { ok, error };
        });
        return answer.ok ? { ok: true } : { ok: false, error: answer.error };
      },
      // A tile driver op, delivered the way the main window delivers the engine's generic
      // `tile_read` / `tile_act`; resolves with the driver's answer.
      drive: async (op: Record<string, unknown>) => {
        const [frameId] = appActionTargets();
        if (!frameId) return { ok: false, error: "no open tile takes actions" };
        let answer: { ok: boolean; error: string | null; result?: unknown } = {
          ok: false,
          error: "no answer",
        };
        await runAppActionRequest(
          { requestId: "harness-drive", frameId, kind: "drive", op },
          async (_, ok, error, result) => {
            answer = { ok, error, result };
          },
        );
        return answer.ok ? { ok: true, result: answer.result } : { ok: false, error: answer.error };
      },
      // An agent's tile_settings patch on the open tile, through the same store as the page's own.
      setSettings: async (patch: Record<string, unknown>) => {
        api.setAppSettings(patch);
      },
      // The pane's own prefs entry, and a pick in a React chat composer written to it the way
      // the app's composers write theirs (the harness entry has no dashboard ref: a `pane:` key).
      panePrefs: () => readDashboardPrefs(prefsKey()),
      composerPick: (e: string, name: string) =>
        updateDashboardPrefs(prefsKey(), (data) => ({
          reactionRecents: toTuples([
            { e, name, toneable: 0 },
            ...fromTuples(data.reactionRecents).filter((r) => r.e !== e),
          ]),
        })),
    };
  }, []);
  if (!fixtures) return null;
  return (
    <>
      <button id="opener">Host</button>
      <div data-xterm-host>
        <div data-pane-id="terminal">
          <div className="xterm">
            <textarea id="terminal" aria-label="terminal" />
          </div>
        </div>
      </div>
      <FullscreenOverlayShell
        isFullscreen={overlay}
        onExit={() => maximize(false)}
        testId="overlay"
        header={
          <div data-testid="overlay-strip">
            {fixtures.title ?? "Pane"} · private
            <button onClick={() => maximize(false)}>Exit</button>
          </div>
        }
      >
        {(["a", "b"] as const).map((id) => (
          <div
            key={id}
            ref={sections[id]}
            data-section={id}
            style={{
              width: overlay ? "100%" : (fixtures.width ?? 320),
              height: id === section ? (fixtures.height ?? 480) : 0,
            }}
          />
        ))}
        {open &&
          createPortal(
            <div style={{ height: "100%", display: visible ? "block" : "none" }}>
              <SlotDashboardHost
                slotId={fixtures.slotId ?? "right-pane"}
                headerless={fixtures.slotId === "dock" || fixtures.slotId === "file-nav"}
                refreshKey={refreshKey}
                contentRoot="/fixture"
                visible={visible}
                entry={{
                  id: fixtures.id,
                  title: fixtures.title ?? "Pane",
                  path: `/fixture/${fixtures.id}/${fixtures.file}`,
                  panelId:
                    fixtures.slotId === "dock" ? DOCK_FRAME_PANEL_ID : `harness:${fixtures.id}`,
                  panesDir: `/fixture/${fixtures.id}`,
                  scope: "private",
                  ...(fixtures.surface ? { surface: fixtures.surface } : {}),
                }}
                intent={intent}
              />
            </div>,
            body,
          )}
      </FullscreenOverlayShell>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <VerbConfirmationProvider>
    <HostMenuLayer>
      <Host />
    </HostMenuLayer>
  </VerbConfirmationProvider>,
);
