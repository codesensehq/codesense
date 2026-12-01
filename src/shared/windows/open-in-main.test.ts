// SPDX-License-Identifier: MIT
/** `main`'s side of an open a satellite sends it: the team key maps to the team for
 *  `openFileInTeam`, a team that can't be made active shows one toast, and `edit` applies only
 *  to `main`'s active tab. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  openFileInTeam: vi.fn(),
  switchContext: vi.fn(),
  toastError: vi.fn(),
  requestEdit: vi.fn(),
  activeTab: {} as Record<string, string>,
}));

vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: spies.openFileInTeam }));
vi.mock("@/features/viewer/lib/context-switch", () => ({ switchContext: spies.switchContext }));
vi.mock("sonner", () => ({ toast: { error: spies.toastError } }));
vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: {
    getState: () => ({ activeTab: spies.activeTab, requestEditActiveFile: spies.requestEdit }),
  },
}));

import { onOpenInMain, type OpenInMain } from "./open-in-main";

const PATH = "/home/me/.codesense/acme/docs/content/plans/a.html";

function open(overrides: Partial<OpenInMain> = {}): OpenInMain {
  return {
    team: "acme:docs",
    path: PATH,
    edit: false,
    openInNewTab: false,
    hash: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  spies.activeTab = {};
});

describe("onOpenInMain", () => {
  it("opens the file in its team with the new-tab flag and the hash, switching team", () => {
    onOpenInMain(open({ openInNewTab: true, hash: "#plan" }));
    expect(spies.openFileInTeam).toHaveBeenCalledTimes(1);
    const [file, options] = spies.openFileInTeam.mock.calls[0];
    expect(file).toEqual({ org: "acme", team: "docs", path: PATH });
    expect(options).toMatchObject({ newTab: true, hash: "#plan" });
    options.switchTeam("acme:docs");
    expect(spies.switchContext).toHaveBeenCalledWith({ teamKey: "acme:docs" }, "nav");
  });

  it("shows one toast and changes nothing for a team that isn't available", () => {
    spies.openFileInTeam.mockImplementation(() => {
      throw new Error("unavailable: can't switch to team docs in acme");
    });
    onOpenInMain(open({ edit: true }));
    expect(spies.toastError).toHaveBeenCalledTimes(1);
    expect(spies.toastError).toHaveBeenCalledWith(
      "Couldn’t open a.html: that team isn’t available",
    );
    expect(spies.requestEdit).not.toHaveBeenCalled();
  });

  it("edits only when the opened path is main's active tab", () => {
    spies.openFileInTeam.mockImplementation(() => {
      spies.activeTab["acme:docs"] = PATH;
    });
    onOpenInMain(open({ edit: true }));
    expect(spies.requestEdit).toHaveBeenCalledWith("acme:docs");
  });

  it("drops edit for a path main doesn't show, such as one a satellite holds", () => {
    spies.openFileInTeam.mockImplementation(() => {
      spies.activeTab["acme:docs"] = "/home/me/.codesense/acme/docs/content/other.md";
    });
    onOpenInMain(open({ edit: true }));
    expect(spies.requestEdit).not.toHaveBeenCalled();
  });

  it("ignores an open with no team in its key", () => {
    onOpenInMain(open({ team: "acme:_none" }));
    expect(spies.openFileInTeam).not.toHaveBeenCalled();
  });
});
