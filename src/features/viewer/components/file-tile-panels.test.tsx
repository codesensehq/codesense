// SPDX-License-Identifier: MIT
/**
 * A file tile's panels around its body: the Metadata band above it while its ⋯ Metadata is on
 * and the tile isn't editing, and the "Relate a file…" picker its Related ▸ opens.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";

import { resetTileFileEditForTests, setTileFileEditing } from "../lib/tile-file-edit";
import { resetTileFilePanelsForTests, setTileFilePanel } from "../lib/tile-file-panels";

const STORY = "/orgs/acme/core/content/epic-a/login.md";
const CONTENT = "/orgs/acme/core/content";

const band = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock("./metadata-band", () => ({
  MetadataBand: (props: Record<string, unknown>) => {
    band.props = props;
    return (
      <div data-testid="metadata-band">
        <button type="button" onClick={props.onClose as () => void}>
          Close band
        </button>
      </div>
    );
  },
}));
vi.mock("./quick-open-dialog", () => ({
  QuickOpenDialog: (props: {
    open: boolean;
    onClose(): void;
    onSelect(id: string): void;
    items: { id: string }[];
  }) =>
    props.open ? (
      <div data-testid="relate-picker" data-items={props.items.map((i) => i.id).join(",")}>
        <button type="button" onClick={() => props.onSelect(props.items[0].id)}>
          Pick
        </button>
        <button type="button" onClick={props.onClose}>
          Cancel
        </button>
      </div>
    ) : null,
}));
const repos = vi.hoisted(() => ({ list: vi.fn(async () => [{ name: "app" }]) }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  listSourceReposForTeam: repos.list,
}));
const relate = vi.hoisted(() => ({ relateDoc: vi.fn(async () => {}) }));
vi.mock("@/features/dashboard/lib/relate-doc", () => ({
  relateDoc: relate.relateDoc,
  unrelateDoc: vi.fn(),
}));
vi.mock("@/features/dashboard/lib/relate-candidates", () => ({
  collectRelateCandidates: (_tree: unknown, exclude: Set<string>) =>
    ["/orgs/acme/core/content/a.md", "/orgs/acme/core/content/epic-a/login.md"]
      .filter((p) => !exclude.has(p))
      .map((filePath) => ({ filePath, fileName: filePath.split("/").pop() })),
}));
vi.mock("./use-tile-doc-relations", () => ({
  useTileDocRelations: () => ({
    tree: {},
    relations: { supportingDocs: [], docIdentity: {}, resolveCtx: {} },
  }),
}));
vi.mock("@/shared/hooks/use-team-pipeline-repo-path", () => ({
  useTeamPipelineRepoPath: () => "/orgs/acme/core",
}));

import { FileTilePanels } from "./file-tile-panels";

const KEY = "doc:acme:core/epic-a/login.md";
const FILE = { filePath: STORY, teamContentPath: CONTENT, teamKey: "acme:core", private: false };

beforeEach(() => {
  resetTileFilePanelsForTests();
  resetTileFileEditForTests();
  band.props = null;
  repos.list.mockClear();
  relate.relateDoc.mockClear();
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "core" }, { name: "web" }] }],
  } as never);
});

function renderPanels() {
  return render(
    <FileTilePanels tileKey={KEY} file={FILE}>
      <div data-testid="body" />
    </FileTilePanels>,
  );
}

describe("a file tile's panels", () => {
  it("draw only the body until a panel opens", () => {
    renderPanels();
    expect(screen.getByTestId("body")).toBeTruthy();
    expect(screen.queryByTestId("metadata-band")).toBeNull();
    expect(screen.queryByTestId("relate-picker")).toBeNull();
  });

  it("draw the Metadata band above the body for the tile's file and team", async () => {
    renderPanels();
    act(() => setTileFilePanel(KEY, "metadata", true));
    const shown = screen.getByTestId("metadata-band");
    expect(
      shown.compareDocumentPosition(screen.getByTestId("body")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(band.props).toMatchObject({
      filePath: STORY,
      repoPath: "/orgs/acme/core",
      orgRoot: "/orgs/acme",
      orgSlug: "acme",
      team: "core",
      knownTeams: ["core", "web"],
      readOnly: false,
    });
    await waitFor(() => expect(band.props?.sourceRepoOptions).toEqual([{ name: "app" }]));
    expect(repos.list).toHaveBeenCalledWith("/orgs/acme", "acme", "core");
  });

  it("close the band from the band, which keeps the body mounted", () => {
    renderPanels();
    const body = screen.getByTestId("body");
    act(() => setTileFilePanel(KEY, "metadata", true));
    fireEvent.click(screen.getByRole("button", { name: "Close band" }));
    expect(screen.queryByTestId("metadata-band")).toBeNull();
    expect(screen.getByTestId("body")).toBe(body);
  });

  it("hide the band while the tile edits", () => {
    renderPanels();
    act(() => {
      setTileFilePanel(KEY, "metadata", true);
      setTileFileEditing(KEY, true);
    });
    expect(screen.queryByTestId("metadata-band")).toBeNull();
  });

  it("offer every other file to relate, and relate the pick to the tile's file", () => {
    renderPanels();
    act(() => setTileFilePanel(KEY, "relate", true));
    const picker = screen.getByTestId("relate-picker");
    expect(picker.dataset.items).toBe("/orgs/acme/core/content/a.md");
    fireEvent.click(screen.getByRole("button", { name: "Pick" }));
    expect(relate.relateDoc).toHaveBeenCalledWith(STORY, "/orgs/acme/core/content/a.md");
  });

  it("close the picker on cancel", () => {
    renderPanels();
    act(() => setTileFilePanel(KEY, "relate", true));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("relate-picker")).toBeNull();
  });
});
