// SPDX-License-Identifier: MIT
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const copy = vi.hoisted(() => ({ handleCopy: vi.fn() }));
vi.mock("@/shared/hooks/use-copy-to-clipboard", () => ({
  useCopyToClipboard: () => ({ handleCopy: copy.handleCopy, copiedValue: null }),
}));
const pdf = vi.hoisted(() => ({ exportViewerToPdf: vi.fn(async () => {}) }));
vi.mock("../lib/export-pdf", async (original) => ({
  ...(await original<typeof import("../lib/export-pdf")>()),
  exportViewerToPdf: pdf.exportViewerToPdf,
}));
const cap = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/shared/lib/capabilities")>()),
  useCapability: () => ({ on: cap.on }),
}));
vi.mock("../lib/tile-doc-file", async (original) => ({
  ...(await original<typeof import("../lib/tile-doc-file")>()),
  useTileDocFile: (key: string) => {
    const path = key.split("/").slice(1).join("/");
    return {
      filePath: `/orgs/acme/core/content/${path}`,
      teamContentPath: "/orgs/acme/core/content",
      teamKey: "acme:core",
    };
  },
}));

const fit = vi.hoisted(() => ({ folders: true }));
vi.mock("@/shared/tiling/use-tile-size-class", async (original) => ({
  ...(await original<typeof import("@/shared/tiling/use-tile-size-class")>()),
  useTabBarFit: () => ({ folders: fit.folders, agentNames: true, fits: 4 }),
}));

vi.mock("./file-related-menu", async () => {
  const { DropdownMenuItem } = await import("@/components/ui/dropdown-menu");
  return { FileRelatedMenu: () => <DropdownMenuItem>Related</DropdownMenuItem> };
});

import {
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
} from "../lib/tile-file-edit";
import { resetTileFilePanelsForTests, useTileFilePanel } from "../lib/tile-file-panels";
import {
  resetTilePrivateOverridesForTests,
  setTilePrivateOverride,
  tilePrivateOverrideOf,
} from "../lib/tile-private-override";
import { registerSnapshotTrigger } from "@/shared/lib/snapshot-request";
import { FileTabMenu } from "./file-tab-menu";

const NOTES = "doc:acme:core/notes/plan.md";
const PAGE = "doc:acme:core/dashboards/board.html";
const PAGE_PATH = "/orgs/acme/core/content/dashboards/board.html";

beforeEach(() => {
  copy.handleCopy.mockReset();
  pdf.exportViewerToPdf.mockClear();
  cap.on = true;
  fit.folders = true;
  resetTileFileEditForTests();
  resetTileFilePanelsForTests();
  resetTilePrivateOverridesForTests();
});

const MINE = {
  path: "/h/users/42/scratch/orgs/acme/core/content/notes/plan.md",
  contentRoot: "/h/users/42/scratch/orgs/acme/core/content",
  shown: true,
};

function MetadataPanel({ tileKey }: { tileKey: string }) {
  return <output data-testid="metadata">{String(useTileFilePanel(tileKey, "metadata"))}</output>;
}

async function openMenu(key: string) {
  render(
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">More</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <FileTabMenu tileKey={key} />
        </DropdownMenuContent>
      </DropdownMenu>
      <MetadataPanel tileKey={key} />
    </>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
    button: 0,
    ctrlKey: false,
  });
  await screen.findAllByRole("menuitem");
  return [...screen.getByRole("menu").querySelectorAll<HTMLElement>('[role^="menuitem"]')];
}

describe("a file tab's ⋯ items", () => {
  it("are Related, Metadata, Copy path then Export to PDF", async () => {
    const items = await openMenu(NOTES);
    expect(items.map((item) => item.textContent)).toEqual([
      "Related",
      "Metadata",
      "Copy path",
      "Export to PDF",
    ]);
  });

  it("have no Edit source or Show rendered item: the tab bar's switch and ⇧⌘V own the mode", async () => {
    setTileFileEditing(NOTES, true);
    const labels = (await openMenu(NOTES)).map((item) => item.textContent);
    expect(labels).not.toContain("Edit source");
    expect(labels).not.toContain("Show rendered");
    expect(labels).not.toContain("Rendered");
  });

  it("carry the Rendered · Source switch in a tile too narrow to draw it, set on the tile's mode flag", async () => {
    fit.folders = false;
    const items = await openMenu(NOTES);
    expect(items.slice(0, 2).map((item) => item.textContent)).toEqual(["Rendered", "Source⇧⌘V"]);
    expect(items[0]!.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(items[1]!);
    expect(isTileFileEditing(NOTES)).toBe(true);
  });

  it("carry no Rendered · Source items for a file with no modes", async () => {
    fit.folders = false;
    const items = await openMenu("doc:acme:core/src/app.ts");
    expect(items.map((item) => item.textContent)).not.toContain("Rendered");
  });

  it("add Snapshot to context for an HTML file only", async () => {
    const html = (await openMenu(PAGE)).map((item) => item.textContent);
    expect(html).toEqual([
      "Related",
      "Metadata",
      "Copy path",
      "Export to PDF",
      "Snapshot to context",
    ]);
    cleanup();
    expect((await openMenu(NOTES)).map((item) => item.textContent)).not.toContain(
      "Snapshot to context",
    );
  });

  it("run the page's snapshot request from Snapshot to context", async () => {
    const trigger = vi.fn();
    const unregister = registerSnapshotTrigger(PAGE_PATH, trigger);
    const items = await openMenu(PAGE);
    fireEvent.click(items.find((item) => item.textContent === "Snapshot to context")!);
    expect(trigger).toHaveBeenCalledTimes(1);
    unregister();
  });

  it("leave Snapshot to context inert while no live page offers it", async () => {
    const item = (await openMenu(PAGE)).find((i) => i.textContent === "Snapshot to context")!;
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("toggle the tile's Metadata band, which outlives the menu", async () => {
    const metadata = (await openMenu(NOTES)).find((item) => item.textContent === "Metadata")!;
    expect(metadata.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(metadata);
    expect(screen.getByTestId("metadata").textContent).toBe("true");
  });

  it("show Metadata checked while the band is open", async () => {
    const items = await openMenu(NOTES);
    fireEvent.click(items.find((item) => item.textContent === "Metadata")!);
    fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
      button: 0,
      ctrlKey: false,
    });
    const again = await screen.findByRole("menuitemcheckbox", { name: "Metadata" });
    expect(again.getAttribute("aria-checked")).toBe("true");
  });

  it("have no Metadata while the tile edits", async () => {
    setTileFileEditing(NOTES, true);
    const items = await openMenu(NOTES);
    expect(items.map((item) => item.textContent)).not.toContain("Metadata");
  });

  it("copy the file's path", async () => {
    fireEvent.click((await openMenu(NOTES)).find((item) => item.textContent === "Copy path")!);
    expect(copy.handleCopy).toHaveBeenCalledWith("/orgs/acme/core/content/notes/plan.md");
  });

  it("export the file from its team's content", async () => {
    const items = await openMenu(NOTES);
    fireEvent.click(items.find((item) => item.textContent === "Export to PDF")!);
    expect(pdf.exportViewerToPdf).toHaveBeenCalledWith(
      "/orgs/acme/core/content/notes/plan.md",
      "/orgs/acme/core/content",
    );
  });

  it("export an HTML file too", async () => {
    const items = await openMenu("doc:acme:core/board.html");
    expect(items.map((item) => item.textContent)).toContain("Export to PDF");
  });

  it("keep Export to PDF, inert, where this OS can't export", async () => {
    cap.on = false;
    const items = await openMenu(NOTES);
    const exportItem = items.find((item) => item.textContent?.startsWith("Export to PDF"))!;
    expect(exportItem.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(exportItem);
    expect(pdf.exportViewerToPdf).not.toHaveBeenCalled();
  });

  it("end with Show team version while the tile shows a private override", async () => {
    setTilePrivateOverride(NOTES, MINE);
    const items = await openMenu(NOTES);
    expect(items.at(-1)?.textContent).toBe("Show team version");
    fireEvent.click(items.at(-1)!);
    expect(tilePrivateOverrideOf(NOTES)?.shown).toBe(false);
  });

  it("end with Show private version once the team's file shows", async () => {
    setTilePrivateOverride(NOTES, { ...MINE, shown: false });
    const items = await openMenu(NOTES);
    expect(items.at(-1)?.textContent).toBe("Show private version");
    fireEvent.click(items.at(-1)!);
    expect(tilePrivateOverrideOf(NOTES)?.shown).toBe(true);
  });

  it("have neither version item for a team file, nor while the tile edits", async () => {
    let labels = (await openMenu(NOTES)).map((item) => item.textContent);
    expect(labels.some((label) => label?.includes(" version"))).toBe(false);
    cleanup();
    setTilePrivateOverride(NOTES, MINE);
    setTileFileEditing(NOTES, true);
    labels = (await openMenu(NOTES)).map((item) => item.textContent);
    expect(labels.some((label) => label?.includes(" version"))).toBe(false);
  });
});
