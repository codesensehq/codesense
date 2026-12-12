// SPDX-License-Identifier: MIT
vi.mock("@/features/dashboard/lib/verb-dispatch", async () =>
  (await import("@/test/verb-dispatch-mock")).openVerbDispatchMock(),
);
vi.mock("@/shared/lib/local-profile-session", () => ({ rendererPrincipal: async () => "42" }));
import { frameFixture, FrameMessageEvent } from "../../../../tests/support/fixtures/frame";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";

// Seam: a docs page's ‹ › ask the host for their tab's history and step it. A frame reaches only
// its own tab, and only with its own token.
const { tauriInvoke, docs } = vi.hoisted(() => ({
  tauriInvoke: vi.fn(),
  docs: {
    history: vi.fn((..._: unknown[]) => ({ canBack: true, canForward: false }) as unknown),
    step: vi.fn((..._: unknown[]) => true),
  },
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: (cmd: string, args?: unknown) => tauriInvoke(cmd, args) };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@/features/viewer/lib/docs-page-nav", () => ({
  docsPageHistory: docs.history,
  stepDocsPage: docs.step,
}));

import { pushPageHistory } from "@/features/viewer/lib/tile-page-history";

import { HtmlViewer } from "./html-viewer";

const PORT = 9321;
const DOC = "/ctx/docs/getting-started/content/a.html";
const ROOT = "/ctx/docs/getting-started/content";
const TEAM = "codesense/docs:getting-started";

function stubTauri(cmd: string, args?: unknown): unknown {
  switch (cmd) {
    case "get_http_api_port":
      return PORT;
    case "mint_frame":
      return frameFixture((args as { args: import("@/tauri/commands").MintFrameArgs }).args, PORT);
    case "resolve_frame_grant":
      return frameFixture({ documentPath: DOC, contentRoot: ROOT, slot: "centre" }, PORT).grant;
    case "read_file":
      return "<!doctype html><html><head></head><body>page</body></html>";
    case "dashboard_probe_sessions_alive":
      return [];
    default:
      return null;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 200 }));
  tauriInvoke.mockImplementation(async (cmd: string, args?: unknown) => stubTauri(cmd, args));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount() {
  render(<HtmlViewer filePath={DOC} teamContentPath={ROOT} hostTeamKey={TEAM} />);
  await waitFor(() => expect(document.querySelector("iframe")?.getAttribute("src")).toBeTruthy());
  const iframe = document.querySelector("iframe")!;
  const fakeWindow = { postMessage: vi.fn() } as unknown as Window;
  Object.defineProperty(iframe, "contentWindow", { value: fakeWindow, configurable: true });
  const send = (data: Record<string, unknown>, token = "frame-token") =>
    window.dispatchEvent(
      new FrameMessageEvent("message", {
        origin: `http://f-test.localhost:${PORT}`,
        data: { token, ...data },
        source: fakeWindow,
      }),
    );
  return { reply: fakeWindow.postMessage as ReturnType<typeof vi.fn>, send };
}

describe("a docs page's history messages", () => {
  it("answers a state request with its own tab's history, to the frame's origin", async () => {
    const { reply, send } = await mount();
    send({ type: "codesense:page-history", op: "state" });
    await waitFor(() => expect(reply).toHaveBeenCalled());
    expect(reply).toHaveBeenCalledWith(
      { type: "codesense:page-history-state", history: { canBack: true, canForward: false } },
      `http://f-test.localhost:${PORT}`,
    );
    expect(docs.history).toHaveBeenCalledWith(TEAM, TEAM, DOC);
  });

  it("steps back and forward for its own page, naming no tab of its own", async () => {
    const { send } = await mount();
    send({ type: "codesense:page-history", op: "back", key: "doc:other" });
    send({ type: "codesense:page-history", op: "forward" });
    expect(docs.step.mock.calls).toEqual([
      [TEAM, TEAM, DOC, -1],
      [TEAM, TEAM, DOC, 1],
    ]);
  });

  it("ignores a message with the wrong token, an unknown op, and says nothing back", async () => {
    const { reply, send } = await mount();
    send({ type: "codesense:page-history", op: "back" }, "forged");
    send({ type: "codesense:page-history", op: "state" }, "forged");
    send({ type: "codesense:page-history", op: "sideways" });
    expect(docs.step).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("tells a page kept alive in a hidden tab when its tab's history moves", async () => {
    const { reply, send } = await mount();
    send({ type: "codesense:ready" });
    docs.history.mockReturnValue({ canBack: false, canForward: true });
    pushPageHistory("doc:any", "/a.html", "/b.html");
    await waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        { type: "codesense:page-history-state", history: { canBack: false, canForward: true } },
        expect.anything(),
      ),
    );
  });
});
