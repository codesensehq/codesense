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

const ops = vi.hoisted(() => ({ newFileLike: vi.fn(), duplicateFileTile: vi.fn() }));
vi.mock("../lib/file-ops", () => ops);
const cmd = vi.hoisted(() => ({ fileReveal: vi.fn(), fileOpenDefault: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...cmd,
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
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { registerSnapshotTrigger } from "@/shared/lib/snapshot-request";
import { useTabRenameRequestStore } from "../lib/terminal-tab-keys";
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
  return (
    <>
      <output data-testid="metadata">{String(useTileFilePanel(tileKey, "metadata"))}</output>
      <output data-testid="history">{String(useTileFilePanel(tileKey, "history"))}</output>
    </>
  );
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

const TAIL = [
  "Rename…",
  "Duplicate",
  "Move to…",
  "Version history…",
  "Metadata",
  "Related",
  "Export as",
  "Share…",
  "Copy path",
  "Reveal in Finder",
  "Open in default app",
];

const labelsOf = (items: HTMLElement[]) => items.map((item) => item.textContent);
const itemNamed = (items: HTMLElement[], label: string) =>
  items.find((item) => item.textContent === label)!;

describe("a file tab's ⋯ items", () => {
  it("are one list for Markdown, HTML, code and a drawing, each led by its New item", async () => {
    const news = {
      "doc:acme:core/notes/plan.md": "New Markdown",
      "doc:acme:core/src/app.ts": "New file",
      "doc:acme:core/draw/a.excalidraw": "New drawing",
    };
    for (const [key, label] of Object.entries(news)) {
      const labels = labelsOf(await openMenu(key));
      expect(labels.slice(labels.indexOf(label))).toEqual([label, ...TAIL]);
      cleanup();
    }
    const html = labelsOf(await openMenu(PAGE));
    expect(html).toEqual(["Snapshot to context", "New HTML", ...TAIL]);
  });

  it("call the file ops from New, Duplicate and Rename", async () => {
    const items = await openMenu(NOTES);
    fireEvent.click(itemNamed(items, "New Markdown"));
    expect(ops.newFileLike).toHaveBeenCalledWith(NOTES);
    cleanup();
    fireEvent.click(itemNamed(await openMenu(NOTES), "Duplicate"));
    expect(ops.duplicateFileTile).toHaveBeenCalledWith(NOTES);
    cleanup();
    fireEvent.click(itemNamed(await openMenu(NOTES), "Rename…"));
    expect(useTabRenameRequestStore.getState().request?.tabId).toBe(NOTES);
  });

  it("open the history panel from Version history…", async () => {
    fireEvent.click(itemNamed(await openMenu(NOTES), "Version history…"));
    expect(screen.getByTestId("history").textContent).toBe("true");
  });

  it("reveal the file and open it in its default app", async () => {
    fireEvent.click(itemNamed(await openMenu(NOTES), "Reveal in Finder"));
    expect(cmd.fileReveal).toHaveBeenCalledWith("/orgs/acme/core/content/notes/plan.md");
    cleanup();
    fireEvent.click(itemNamed(await openMenu(NOTES), "Open in default app"));
    expect(cmd.fileOpenDefault).toHaveBeenCalledWith("/orgs/acme/core/content/notes/plan.md");
  });

  it("keep Move to… and Share… off, each with its reason", async () => {
    const items = await openMenu(NOTES);
    for (const label of ["Move to…", "Share…"]) {
      const item = itemNamed(items, label);
      expect(
        item.getAttribute("aria-disabled") ?? item.getAttribute("data-disabled"),
      ).not.toBeNull();
      expect(item.closest("[data-off-reason]")?.getAttribute("title")).toMatch(/slice/);
    }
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
    expect(items.slice(0, 2).map((item) => item.textContent)).toEqual([
      "Rendered",
      `Source${formatKeystrokeDisplay("CmdOrCtrl+Shift+V")}`,
    ]);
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
    expect(labelsOf(await openMenu(PAGE))[0]).toBe("Snapshot to context");
    cleanup();
    expect(labelsOf(await openMenu(NOTES))).not.toContain("Snapshot to context");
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

  it("keep Metadata, inert, while the tile edits", async () => {
    setTileFileEditing(NOTES, true);
    const items = await openMenu(NOTES);
    expect(itemNamed(items, "Metadata").getAttribute("aria-disabled")).toBe("true");
  });

  it("copy the file's path", async () => {
    fireEvent.click((await openMenu(NOTES)).find((item) => item.textContent === "Copy path")!);
    expect(copy.handleCopy).toHaveBeenCalledWith("/orgs/acme/core/content/notes/plan.md");
  });

  async function openExport(key: string) {
    const trigger = itemNamed(await openMenu(key), "Export as");
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    await screen.findByText("PDF");
    return [
      ...screen.getAllByRole("menu").at(-1)!.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
    ];
  }

  it("export a Markdown file as PDF or HTML from its team's content", async () => {
    const items = await openExport(NOTES);
    expect(labelsOf(items)).toEqual(["PDF", "HTML"]);
    fireEvent.click(itemNamed(items, "PDF"));
    expect(pdf.exportViewerToPdf).toHaveBeenCalledWith(
      "/orgs/acme/core/content/notes/plan.md",
      "/orgs/acme/core/content",
    );
  });

  it("offer an HTML file PDF only", async () => {
    expect(labelsOf(await openExport("doc:acme:core/board.html"))).toEqual(["PDF"]);
  });

  it("keep PDF, inert, where this OS can't export", async () => {
    cap.on = false;
    const items = await openExport(NOTES);
    const item = itemNamed(items, "PDF");
    expect(item.getAttribute("aria-disabled") ?? item.getAttribute("data-disabled")).not.toBeNull();
    fireEvent.click(item);
    expect(pdf.exportViewerToPdf).not.toHaveBeenCalled();
  });

  it("keep a drawing's PNG and SVG inert", async () => {
    const items = await openExport("doc:acme:core/draw/a.excalidraw");
    expect(labelsOf(items)).toEqual(["PDF", "PNG", "SVG"]);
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
