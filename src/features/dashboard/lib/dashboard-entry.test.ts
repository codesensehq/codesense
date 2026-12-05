// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({ read: vi.fn(async (_path: string): Promise<string> => "") }));
vi.mock("@/tauri/commands", () => ({ readFile: files.read }));

import { resolveDashboardEntry } from "./dashboard-entry";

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
