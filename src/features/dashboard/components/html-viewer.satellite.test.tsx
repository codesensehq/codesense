// SPDX-License-Identifier: MIT
/**
 * A live dashboard in a satellite: its item is read-only there, so the host menu offers no
 * Edit source (`main`, the control, offers it); and a satellite holds one item, so the menu's
 * Open as Tab and a link into another team open in `main` (`openInMain`). A satellite that
 * renders a workspace or group (`shell: true`) edits and opens in itself instead.
 */
import { HostMenuContext } from "@/features/shell/host-menu-context";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ ipc: vi.fn(), main: false }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: (command: string, args: unknown) => h.ipc(command, args),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@/shared/lib/current-window", async (original) => ({
  ...(await original<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => h.main,
}));
vi.mock("@/shared/windows/move-commands", async (original) => ({
  ...(await original<typeof import("@/shared/windows/move-commands")>()),
  openInMain: vi.fn(async () => {}),
}));

import { useViewerStore } from "@/shared/stores/viewer-store";
import { openInMain } from "@/shared/windows/move-commands";
import { installSliceSource } from "@/shared/windows/slice";

import { HtmlViewer } from "./html-viewer";

const record = {
  kind: "private",
  documentPath: "/ctx/content/board.html",
  frameId: "fresh",
  origin: "http://f-fresh.localhost:9321",
  token: "frame-secret",
  grant: {
    frameId: "fresh",
    principal: "human",
    dashboard: "/ctx/content/board.html",
    slot: "centre",
    team: null,
    scope: "open",
  },
};

const OPS_PLAN = { org: "acme", team: "ops", path: "/orgs/acme/ops/content/plan.md" };

beforeEach(() => {
  h.main = false;
  h.ipc.mockImplementation(async (command: string) => {
    if (command === "get_http_api_port") return 9321;
    if (command === "local_profile_status") return { active: { principal: "human" } };
    if (command === "get_proxy_capability") return "process-secret";
    if (command === "mint_frame") return record;
    if (command === "resolve_frame_grant") return record.grant;
    if (command === "live_hub_view_key") return "all";
    if (command === "verb_dispatch") return { status: "admit", callId: "menu-call" };
    if (command === "bridge_resolve_open_target") return OPS_PLAN;
    return null;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ status: 200 })),
  );
});
let uninstall = () => {};
/** Makes this window a shell window, showing `layoutRef`. */
function inShellWindow(layoutRef: string | null) {
  const slice = { label: "pane-3", layoutRef, items: [], shell: true };
  uninstall = installSliceSource({ current: () => slice, subscribe: () => () => {} });
}

afterEach(() => {
  uninstall();
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Renders the dashboard, live, and returns the window its frame posts from. */
async function liveDashboard(viewer: ReactElement): Promise<Window> {
  await act(async () => {
    render(viewer);
  });
  await waitFor(() => expect(document.querySelector("iframe")?.src).toContain(record.origin));
  const frame = document.querySelector("iframe")!;
  const source = { postMessage: vi.fn() } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: source, configurable: true });
  return source;
}

async function menuDashboard(props: Partial<ComponentProps<typeof HtmlViewer>> = {}) {
  const show = vi.fn().mockResolvedValue({ closed: true });
  const source = await liveDashboard(
    <HostMenuContext.Provider value={show}>
      <HtmlViewer filePath={record.documentPath} teamContentPath="/ctx/content" {...props} />
    </HostMenuContext.Provider>,
  );
  window.dispatchEvent(
    new MessageEvent("message", {
      source,
      origin: record.origin,
      data: {
        type: "codesense:invoke",
        id: 1,
        command: "showMenu",
        token: record.token,
        args: {
          anchorRect: { x: 0, y: 0, width: 20, height: 20 },
          items: [{ id: "inspect", label: "Inspect" }],
        },
      },
    }),
  );
  await waitFor(() => expect(show).toHaveBeenCalled());
  return show.mock.calls[0][0].dashboard;
}

it("a satellite's dashboard menu offers no Edit source", async () => {
  const dashboard = await menuDashboard();
  expect(dashboard).toBeDefined();
  expect(dashboard.editSource).toBeUndefined();
});

it("main's offers it (control)", async () => {
  h.main = true;
  const dashboard = await menuDashboard();
  expect(dashboard.editSource).toEqual(expect.any(Function));
});

it("a satellite's Open as Tab on a pane opens it in main", async () => {
  const dashboard = await menuDashboard({
    hostTeamKey: "acme:docs",
    pane: { contentRoot: "/ctx/content", panesDir: "/ctx/panes", fileName: "board.html" },
  });
  dashboard.openAsTab();
  expect(openInMain).toHaveBeenCalledWith({
    team: "acme:docs",
    path: record.documentPath,
    openInNewTab: true,
  });
});

it("a satellite sends a link into another team's content to main", async () => {
  const onNavigate = vi.fn();
  const source = await liveDashboard(
    <HtmlViewer
      filePath={record.documentPath}
      teamContentPath="/ctx/content"
      onNavigate={onNavigate}
    />,
  );
  window.dispatchEvent(
    new MessageEvent("message", {
      source,
      origin: record.origin,
      data: {
        type: "codesense:navigate",
        token: record.token,
        href: `${OPS_PLAN.path}#risks`,
        metaKey: true,
      },
    }),
  );
  await waitFor(() =>
    expect(openInMain).toHaveBeenCalledWith({
      team: "acme:ops",
      path: OPS_PLAN.path,
      openInNewTab: true,
      hash: "#risks",
    }),
  );
  expect(onNavigate).not.toHaveBeenCalled();
});

it.each([
  ["showing a group", "acme:fg-morning"],
  ["that shows nothing", null],
])("a shell window %s offers Edit source and opens a pane as a tab in itself", async (_, shows) => {
  inShellWindow(shows);
  const openFile = vi.spyOn(useViewerStore.getState(), "openFile").mockImplementation(() => {});
  const dashboard = await menuDashboard({
    hostTeamKey: "acme:docs",
    pane: { contentRoot: "/ctx/content", panesDir: "/ctx/panes", fileName: "board.html" },
  });
  expect(dashboard.editSource).toEqual(expect.any(Function));
  dashboard.openAsTab();
  expect(openFile).toHaveBeenCalledWith("acme:docs", "/ctx/content", record.documentPath);
  expect(openInMain).not.toHaveBeenCalled();
  openFile.mockRestore();
});

it("a shell window opens a link into another team in itself, not in main", async () => {
  inShellWindow("acme:fg-morning");
  const source = await liveDashboard(
    <HtmlViewer
      filePath={record.documentPath}
      teamContentPath="/ctx/content"
      onNavigate={vi.fn()}
    />,
  );
  window.dispatchEvent(
    new MessageEvent("message", {
      source,
      origin: record.origin,
      data: {
        type: "codesense:navigate",
        token: record.token,
        href: `${OPS_PLAN.path}#risks`,
        metaKey: true,
      },
    }),
  );
  await waitFor(() =>
    expect(h.ipc).toHaveBeenCalledWith("bridge_resolve_open_target", expect.anything()),
  );
  await act(async () => {});
  expect(openInMain).not.toHaveBeenCalled();
});
