// SPDX-License-Identifier: MIT
/**
 * The sheet viewer across a reload (an agent's write gives the file a new address): the person
 * stays on their sheet, a write's reveal acts on the read that holds the write, and a newer read
 * drops the one still waiting.
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SheetData, WorkbookData } from "../lib/sheet-types";

const file = vi.hoisted(() => ({ url: "http://files/1" }));
const reads = vi.hoisted(() => ({
  calls: [] as Array<{ resolve: (data: WorkbookData) => void; signal?: AbortSignal }>,
}));
vi.mock("../lib/use-viewer-file-url", () => ({
  useViewerFileUrl: () => ({ status: "ready", url: file.url }),
}));
vi.mock("../lib/file-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/file-gate")>()),
  probeFile: async () => ({ kind: "ready", bytes: new ArrayBuffer(1) }),
}));
vi.mock("../lib/sheet-worker-client", () => ({
  readSheets: (_bytes: ArrayBuffer, signal?: AbortSignal) =>
    new Promise<WorkbookData>((resolve) => reads.calls.push({ resolve, signal })),
}));
vi.mock("./sheet-grid", () => ({ SheetGrid: () => null }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { patchSheetView, sheetViewOf } from "../lib/sheet-view-state";
import { requestReveal, resetTileRevealsForTests } from "../lib/tile-file-reveal";
import SheetViewer from "./sheet-viewer";

const sheet = (name: string): SheetData => ({
  name,
  rows: 3,
  cols: 3,
  shownRows: 3,
  shownCols: 3,
  cells: [],
  merges: [],
  colWidths: [64, 64, 64],
  frozenRows: 0,
  frozenCols: 0,
});
const book = (...names: string[]): WorkbookData => ({ sheets: names.map(sheet) });
const viewer = () => (
  <SheetViewer filePath="/team/q1.xlsx" teamContentPath="/team" tileKey="tile" />
);
/** Answers read `n` with `data`, once it has been asked. */
async function answer(n: number, data: WorkbookData) {
  await waitFor(() => expect(reads.calls[n]).toBeDefined());
  await act(async () => reads.calls[n].resolve(data));
}
const active = () => sheetViewOf("tile")?.active;

beforeEach(() => {
  file.url = "http://files/1";
  reads.calls = [];
  resetTileRevealsForTests();
});
afterEach(() => vi.clearAllMocks());

describe("the sheet viewer across a reload", () => {
  it("keeps the person on the sheet they had open", async () => {
    const { rerender } = render(viewer());
    await answer(0, book("Q1", "Q2"));
    act(() => patchSheetView("tile", { active: 1 }));
    file.url = "http://files/2";
    rerender(viewer());
    await answer(1, book("Q1", "Q2"));
    expect(active()).toBe(1);
  });

  it("acts on a write's reveal once the read that holds the write lands", async () => {
    const { rerender } = render(viewer());
    await answer(0, book("Q1", "Q2"));
    // The write gives the file a new address, and asks for its cell on Q2.
    file.url = "http://files/2";
    rerender(viewer());
    act(() => requestReveal("tile", { cell: { sheet: "Q2", address: "B2" } }));
    expect(active()).toBe(0);
    await answer(1, book("Q1", "Q2"));
    expect(active()).toBe(1);
    expect(sheetViewOf("tile")?.selection?.address).toBe("B2");
  });

  it("drops a read still waiting when a newer one starts", async () => {
    const { rerender } = render(viewer());
    await waitFor(() => expect(reads.calls[0]).toBeDefined());
    file.url = "http://files/2";
    rerender(viewer());
    expect(reads.calls[0].signal?.aborted).toBe(true);
  });
});
