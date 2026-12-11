// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const cmd = vi.hoisted(() => ({
  fileHistory: vi.fn(),
  fileRevisionText: vi.fn(),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...cmd,
}));
const ops = vi.hoisted(() => ({ restoreFileRevision: vi.fn() }));
vi.mock("../lib/file-ops", () => ops);

import { FileHistoryDialog } from "./file-history-dialog";

const rev = (sha: string, subject: string) => ({
  sha,
  shortSha: sha.slice(0, 7),
  author: "Ada",
  at: 1_700_000_000_000,
  subject,
});

beforeEach(() => {
  vi.clearAllMocks();
  cmd.fileRevisionText.mockImplementation(async (_p: string, sha: string) => `text of ${sha}`);
});

describe("Version history", () => {
  it("lists the file's commits, previews the newest and restores the picked one", async () => {
    cmd.fileHistory.mockResolvedValue([rev("bbbbbbb1", "second"), rev("aaaaaaa1", "first")]);
    ops.restoreFileRevision.mockResolvedValue(true);
    const onClose = vi.fn();
    render(<FileHistoryDialog path="/c/notes/a.md" onClose={onClose} />);
    await waitFor(() =>
      expect(screen.getByTestId("file-history-preview").textContent).toBe("text of bbbbbbb1"),
    );
    expect(cmd.fileHistory).toHaveBeenCalledWith("/c/notes/a.md", 50);
    fireEvent.click(screen.getByText("first"));
    await waitFor(() =>
      expect(screen.getByTestId("file-history-preview").textContent).toBe("text of aaaaaaa1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(ops.restoreFileRevision).toHaveBeenCalledWith("/c/notes/a.md", "aaaaaaa1");
  });

  it("restores a Word file's version though it has no text preview", async () => {
    cmd.fileHistory.mockResolvedValue([rev("ccccccc1", "agent edit"), rev("ddddddd1", "before")]);
    cmd.fileRevisionText.mockRejectedValue(new Error("that revision of the file is binary"));
    ops.restoreFileRevision.mockResolvedValue(true);
    const onClose = vi.fn();
    render(<FileHistoryDialog path="/c/report.docx" onClose={onClose} />);
    await waitFor(() =>
      expect(screen.getByTestId("file-history-preview").textContent).toMatch(
        /^No preview for this version/,
      ),
    );
    fireEvent.click(screen.getByText("before"));
    const restore = screen.getByRole("button", { name: "Restore this version" });
    await waitFor(() => expect(restore).toHaveProperty("disabled", false));
    fireEvent.click(restore);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(ops.restoreFileRevision).toHaveBeenCalledWith("/c/report.docx", "ddddddd1");
  });

  it("offers no Restore when the version can't be read at all", async () => {
    cmd.fileHistory.mockResolvedValue([rev("eeeeeee1", "gone")]);
    cmd.fileRevisionText.mockRejectedValue(new Error("the file is not in that revision"));
    render(<FileHistoryDialog path="/c/a.md" onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.getByTestId("file-history-preview").textContent).toBe(
        "the file is not in that revision",
      ),
    );
    expect(screen.getByRole("button", { name: "Restore this version" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("says so for a file with no commits, and offers no Restore", async () => {
    cmd.fileHistory.mockResolvedValue([]);
    render(<FileHistoryDialog path="/c/a.md" onClose={() => {}} />);
    await screen.findByTestId("file-history-empty");
    expect(screen.getByRole("button", { name: "Restore this version" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows why the history could not load", async () => {
    cmd.fileHistory.mockRejectedValue(new Error("not a repository"));
    render(<FileHistoryDialog path="/c/a.md" onClose={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("not a repository");
  });
});
