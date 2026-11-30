// SPDX-License-Identifier: MIT
/**
 * A satellite that answered a return check clean is closing: the view starts no edit, and an
 * edit typed into a session that was already open still reaches the store's dirty paths, so
 * when the round is cancelled the window's next close sees it as dirty.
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
import { isWindowClosing, onReturnCheck, onReturnCheckCancel } from "@/shared/windows/return-check";
import { installSliceSource } from "@/shared/windows/slice";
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
    if (command === "window_return_check_ack") return true;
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
  onReturnCheckCancel();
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

function holdingHandbook() {
  const slice = {
    label: "pane-1",
    layoutRef: null,
    items: [{ kind: "tab" as const, team: key, id: handbook }],
    number: 2,
  };
  installSliceSource({ current: () => slice, subscribe: () => () => {} });
}

function returnCheckAnswers(): boolean[] {
  return calls
    .filter((c) => c.command === "window_return_check_ack")
    .map((c) => Boolean(c.args?.dirty));
}

async function expectHandbook(title = "Shared handbook") {
  expect(await screen.findByRole("heading", { name: title })).toBeVisible();
  expect(useViewerStore.getState().activeTab[key]).toBe(`${root}/team-handbook.md`);
  expect(screen.queryByTestId("context-editor-inset")).toBeNull();
}

describe("a closing window", () => {
  it("an edit typed after a clean answer is dirty once the round is cancelled, so the next close keeps the window", async () => {
    holdingHandbook();
    await openHandbook();
    const editor = await editHandbook();
    await act(() => onReturnCheck({ reason: "close", budgetMs: 50 }));
    expect(isWindowClosing()).toBe(true);
    fireEvent.change(editor, { target: { value: "# Typed while closing" } });
    act(() => onReturnCheckCancel());
    await waitFor(() =>
      expect(useViewerStore.getState().editingDirtyPaths[key] ?? []).toEqual([handbook]),
    );
    await act(() => onReturnCheck({ reason: "close", budgetMs: 50 }));
    expect(returnCheckAnswers()).toEqual([false, true]);
  });

  it("the Edit button starts no edit while the window is closing", async () => {
    holdingHandbook();
    await openHandbook();
    await act(() => onReturnCheck({ reason: "close", budgetMs: 50 }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("textbox", { name: "Editor for team-handbook.md" })).toBeNull();
    act(() => onReturnCheckCancel());
    expect(await editHandbook()).toBeVisible();
  });
});
