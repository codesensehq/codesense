// SPDX-License-Identifier: MIT
import { afterEach, expect, it, vi } from "vitest";

const take = vi.fn<() => Promise<string[]>>();
const open = vi.fn<(path: string) => Promise<boolean>>(async () => true);

vi.mock("@/tauri/commands", () => ({ takeFinderOpens: () => take() }));
vi.mock("@/features/viewer/lib/open-person-file", () => ({
  openPersonFile: (path: string) => open(path),
}));

const { openFinderOpens } = await import("./use-finder-opens");

afterEach(() => vi.clearAllMocks());

it("opens every file Finder queued, in order", async () => {
  take.mockResolvedValue(["/Volumes/Shared/a.md", "/Volumes/Shared/b.csv"]);
  await openFinderOpens();
  expect(open.mock.calls.map(([p]) => p)).toEqual([
    "/Volumes/Shared/a.md",
    "/Volumes/Shared/b.csv",
  ]);
});

it("opens nothing when Finder queued nothing", async () => {
  take.mockResolvedValue([]);
  await openFinderOpens();
  expect(open).not.toHaveBeenCalled();
});
