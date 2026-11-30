// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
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
vi.mock("../lib/tile-doc-file", () => ({
  useTileDocFile: (key: string) => {
    const path = key.split("/").slice(1).join("/");
    return {
      filePath: `/orgs/acme/core/content/${path}`,
      teamContentPath: "/orgs/acme/core/content",
      teamKey: "acme:core",
    };
  },
}));

import { FileTabMenu } from "./file-tab-menu";

const NOTES = "doc:acme:core/notes/plan.md";

beforeEach(() => {
  copy.handleCopy.mockReset();
  pdf.exportViewerToPdf.mockClear();
  cap.on = true;
});

async function openMenu(key: string) {
  render(
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button">More</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <FileTabMenu tileKey={key} />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
    button: 0,
    ctrlKey: false,
  });
  return screen.findAllByRole("menuitem");
}

describe("a file tab's ⋯ items", () => {
  it("are Copy path then Export to PDF", async () => {
    const items = await openMenu(NOTES);
    expect(items.map((item) => item.textContent)).toEqual(["Copy path", "Export to PDF"]);
  });

  it("copy the file's path", async () => {
    fireEvent.click((await openMenu(NOTES))[0]);
    expect(copy.handleCopy).toHaveBeenCalledWith("/orgs/acme/core/content/notes/plan.md");
  });

  it("export the file from its team's content", async () => {
    fireEvent.click((await openMenu(NOTES))[1]);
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
});
