// SPDX-License-Identifier: MIT
/**
 * A live dashboard's host menu in a satellite: its item is read-only there, so the menu
 * offers no Edit source. `main` (the control) offers it.
 */
import { HostMenuContext } from "@/features/shell/host-menu-context";
import { act, cleanup, render, waitFor } from "@testing-library/react";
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
    return null;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function menuDashboard() {
  const show = vi.fn().mockResolvedValue({ closed: true });
  await act(async () => {
    render(
      <HostMenuContext.Provider value={show}>
        <HtmlViewer filePath={record.documentPath} teamContentPath="/ctx/content" />
      </HostMenuContext.Provider>,
    );
  });
  await waitFor(() => expect(document.querySelector("iframe")?.src).toContain(record.origin));
  const frame = document.querySelector("iframe")!;
  const source = { postMessage: vi.fn() } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: source, configurable: true });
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
