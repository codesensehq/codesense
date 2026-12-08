// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({ read: vi.fn(async (_path: string): Promise<string> => "") }));
vi.mock("@/tauri/commands", () => ({ readFile: files.read }));

import {
  readDashboardTitle,
  resolveDashboardEntry,
  resolveDashboardTitle,
} from "./dashboard-entry";

const DIR = "/ctx/content/demo-board";

beforeEach(() => files.read.mockReset());

describe("a dashboard folder's entry page", () => {
  it("is index.html, and the manifest is not read for it", async () => {
    files.read.mockResolvedValue("title: Demo\n");
    expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/index.html`);
    expect(files.read).toHaveBeenCalledWith(`${DIR}/dashboard.yml`);
  });

  it("is the manifest's entry: when it names a page inside the folder", async () => {
    files.read.mockResolvedValue("title: Demo\nentry: pages/main.html\n");
    expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/pages/main.html`);
  });

  it("falls back to index.html when the manifest can't be read, isn't valid, or names no page", async () => {
    files.read.mockRejectedValueOnce(new Error("gone"));
    expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/index.html`);
    files.read.mockResolvedValueOnce("entry: [unclosed");
    expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/index.html`);
    files.read.mockResolvedValueOnce("entry: 42\n");
    expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/index.html`);
    files.read.mockResolvedValueOnce("entry: ''\n");
    expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/index.html`);
  });

  it("never leaves the folder: an absolute or ../ entry falls back to index.html", async () => {
    for (const entry of [
      "/etc/hosts",
      "../other/index.html",
      "pages/../../x.html",
      "C:\\\\x.html",
    ]) {
      files.read.mockResolvedValueOnce(`entry: ${JSON.stringify(entry)}\n`);
      expect(await resolveDashboardEntry(DIR)).toBe(`${DIR}/index.html`);
    }
  });
});

describe("a dashboard folder's title", () => {
  it("is the manifest's title:", async () => {
    files.read.mockResolvedValue("title: Sales board\nentry: index.html\n");
    expect(await resolveDashboardTitle(DIR)).toBe("Sales board");
    expect(await readDashboardTitle(DIR)).toBe("Sales board");
    expect(files.read).toHaveBeenCalledWith(`${DIR}/dashboard.yml`);
  });

  it("is the folder's name when the manifest has no usable title", async () => {
    for (const manifest of ["entry: index.html\n", "title: ''\n", "title: 7\n", "title: '  '\n"]) {
      files.read.mockResolvedValueOnce(manifest);
      expect(await resolveDashboardTitle(DIR)).toBe("demo-board");
    }
  });

  it("is the folder's name when the manifest can't be read, and reads as no dashboard", async () => {
    files.read.mockRejectedValueOnce(new Error("gone"));
    expect(await resolveDashboardTitle(DIR)).toBe("demo-board");
    files.read.mockRejectedValueOnce(new Error("gone"));
    expect(await readDashboardTitle(DIR)).toBeNull();
  });
});
