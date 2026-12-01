// SPDX-License-Identifier: MIT
/**
 * A tab item's real body in a satellite (`satellite-tab-item.tsx` over `renderViewer`), with
 * every Tauri command and listener recorded: each item type calls no command on the
 * satellite denylist (`command_acl.json`), and none listens on a PTY output channel.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  commands: [] as string[],
  events: [] as string[],
}));

vi.mock("@tauri-apps/api/core", async (importActual) => ({
  ...(await importActual<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async (command: string) => {
    h.commands.push(command);
    if (command === "window_team_content_root") return "/home/me/work/acme/docs/content";
    if (command === "read_file") return "# Plan\n\nBody.";
    if (command === "list_panes")
      return { contentRoot: "/home/me/work/acme/mail/content", panes: [] };
    return null;
  }),
}));
vi.mock("@tauri-apps/api/event", async (importActual) => ({
  ...(await importActual<typeof import("@tauri-apps/api/event")>()),
  listen: vi.fn(async (event: string) => {
    h.events.push(event);
    return () => {};
  }),
}));
vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  currentWindow: () => ({ setTitle: async () => {} }),
  isMainWindow: () => false,
}));

import { registerMessageTab } from "@/features/weft/components/inbox-message-dashboard";

import mainOnly from "../../../src-tauri/src/windows/command_acl.json";
import type { ItemKey } from "./item-key";
import { resetMoveCommandsForTests } from "./move-commands";
import { SatelliteTabItem } from "./satellite-tab-item";

const ROOT = "/home/me/work/acme/docs/content";
const tab = (id: string): ItemKey => ({ kind: "tab", team: "acme:docs", id });
const DENIED = new Set(mainOnly.map((row) => row.name));

beforeEach(() => {
  registerMessageTab();
  h.commands.length = 0;
  h.events.length = 0;
});

afterEach(() => {
  cleanup();
  resetMoveCommandsForTests();
});

describe("a tab item's commands in a satellite", () => {
  it.each([
    ["a file", tab(`${ROOT}/notes/plan.ts`)],
    ["a story page", tab(`${ROOT}/pages/release.md`)],
    ["a dashboard", tab(`${ROOT}/mockups.html`)],
    ["an inbox message", tab("virtual://inbox-message/acme/mail/7/Ada")],
  ])("%s calls no main-only command and listens on no PTY channel", async (_, item) => {
    render(<SatelliteTabItem item={item} />);
    await screen.findByText(/mockups\.html|plan\.ts|release\.md|Message from Ada/);
    await vi.waitFor(() => expect(h.commands.length).toBeGreaterThan(0));
    // Let the body's mount effects run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.commands.filter((command) => DENIED.has(command))).toEqual([]);
    expect(h.events.filter((event) => event.startsWith("pty-output-stream"))).toEqual([]);
  });
});
