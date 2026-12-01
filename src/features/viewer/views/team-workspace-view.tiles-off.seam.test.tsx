// SPDX-License-Identifier: MIT
/**
 * With the tiles flag off, the team's view is today's (AC 7): ⌘F opens the team's FindBar over
 * the shown file, and a tab's ✕ or Close Others goes through the team-keyed `closeTab` guard,
 * which keeps a dirty edit open; the file tiles' close check is never asked.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileContentCache } from "@/shared/lib/file-content-cache";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { useOrgStore } from "@/shared/stores/org-store";
import { useConfigStore } from "@/shared/stores/config-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { Org } from "@/shared/types/domain";
import { CLOSED, registerBeforeClose } from "@/shared/tiling/tile-before-close";
import { resetTileKeysForTests, tileKeysOn } from "../lib/tile-key-actions";
import { ViewerTabs } from "../components/viewer-tabs";
import { TeamWorkspaceView } from "./team-workspace-view";

const key = "acme/plans:planning";
const root = "/attached/plans/planning/content";
const org: Org = {
  slug: "acme/plans",
  display_name: "Plans",
  created_at: "",
  remote_url: null,
  config_flags: {},
  people: [],
  org_root: "/attached/plans",
  teams: [{ name: "planning", source_repos: [] }],
};
let diskText = "# Shared handbook\n\nPlan without a source repository.";
const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
type Internals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

beforeEach(() => {
  calls.length = 0;
  diskText = "# Shared handbook\n\nPlan without a source repository.";
  fileContentCache.clear();
  useFileRefreshStore.setState({
    fileRefreshKeys: {},
    contentRefreshKeys: {},
    lastChangedContextFile: {},
  });
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installMockBackend();
  const internals = (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
  const original = internals.invoke.bind(internals);
  internals.invoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "scan_pipeline_tree")
      return {
        dirPath: "",
        dirName: "content",
        absoluteDirPath: String(args?.teamContentPath),
        stories: [],
        docs: [
          { fileName: "team-handbook.md", filePath: `${root}/team-handbook.md`, sourceTeam: null },
        ],
        subEpics: [],
        orderError: null,
        mainDoc: null,
      };
    if (command === "create_file") return undefined;
    if (command === "read_file")
      return String(args?.path).endsWith("sibling.md") ? "# Sibling page" : diskText;
    if (command === "write_content_file") {
      diskText = String(args?.content);
      return undefined;
    }
    return original(command, args);
  };
  useOrgStore.setState({
    orgs: [org],
    stateLoaded: true,
    activeOrgSlug: org.slug,
    activeTeamName: "planning",
    workspaceRepos: {},
    suspendedWorkspaceRepos: {},
  });
  useConfigStore.setState({ initialized: true, repos: [] });
  useViewerStore.setState({
    stateLoaded: true,
    scopeRecoveryComplete: true,
    openedTeams: [key],
    openTabs: {},
    activeTab: {},
    workspaces: {},
    activeWorkspace: {},
    teamPipelineRepoPath: {},
    layoutMode: "viewer",
    terminalVisible: false,
    rightPaneOpen: false,
    pipelineScope: {},
    drillPaths: {},
    navCollapsed: {},
  });
});
afterEach(async () => {
  cleanup();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
});

vi.mock("@/shared/components/code-editor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/components/code-editor")>();
  return {
    ...actual,
    CodeEditor: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value: string;
      onChange?: (text: string) => void;
      ariaLabel?: string;
    }) => (
      <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange?.(e.target.value)} />
    ),
  };
});

async function openHandbook() {
  render(
    <TooltipProvider>
      {/* The title bar's doc tabs, where a tab's ✕ and Close Others live. */}
      <ViewerTabs repoPath="" />
      <TeamWorkspaceView teamKey={key} />
    </TooltipProvider>,
  );
  fireEvent.click((await screen.findAllByText("team-handbook"))[0]);
  await screen.findByRole("heading", { name: "Shared handbook" });
}

async function editHandbook() {
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  return screen.findByRole("textbox", { name: "Editor for team-handbook.md" });
}

const handbook = `${root}/team-handbook.md`;
const openTabs = () => (useViewerStore.getState().openTabs[key] ?? []).map((t) => t.path);

// The file tiles' close check, as tile-dirty-guard registers it: never asked with the flag off.
const tileCheck = vi.fn(async () => CLOSED);
let unregister = () => {};
beforeEach(() => {
  resetTileKeysForTests();
  tileCheck.mockClear();
  unregister = registerBeforeClose(tileCheck);
});
afterEach(() => unregister());

describe("with the tiles flag off", () => {
  it("⌘F opens the team's FindBar over the shown file", async () => {
    await openHandbook();
    expect(screen.queryByPlaceholderText("Find in document...")).toBeNull();
    fireEvent.keyDown(document, { key: "f", metaKey: true });
    expect(await screen.findByPlaceholderText("Find in document...")).toBeVisible();
    expect(tileKeysOn()).toBe(false);
  });

  it("✕ on a dirty edit's tab goes through the team-keyed closeTab guard and keeps it open", async () => {
    await openHandbook();
    const editor = await editHandbook();
    fireEvent.change(editor, { target: { value: "# Unsaved" } });
    await waitFor(() =>
      expect(useViewerStore.getState().editingDirtyPaths[key] ?? []).toEqual([handbook]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close tab" }));
    expect(openTabs()).toEqual([handbook]);
    expect(screen.getByRole("textbox", { name: "Editor for team-handbook.md" })).toHaveValue(
      "# Unsaved",
    );
    expect(tileCheck).not.toHaveBeenCalled();
  });

  it("Close Others refuses while another tab holds a dirty edit, as on main", async () => {
    await openHandbook();
    const editor = await editHandbook();
    fireEvent.change(editor, { target: { value: "# Unsaved" } });
    await waitFor(() =>
      expect(useViewerStore.getState().editingDirtyPaths[key] ?? []).toEqual([handbook]),
    );
    const sibling = `${root}/sibling.md`;
    act(() => useViewerStore.getState().openFile(key, "", sibling));
    await waitFor(() => expect(openTabs()).toEqual([handbook, sibling]));
    const tabs = screen.getAllByRole("button", { name: "Close tab" });
    fireEvent.contextMenu(tabs[1].parentElement!);
    fireEvent.click(await screen.findByText("Close Others"));
    expect(openTabs()).toEqual([handbook, sibling]);
    expect(useViewerStore.getState().editingDirtyPaths[key]).toEqual([handbook]);
    expect(tileCheck).not.toHaveBeenCalled();
  });
});
