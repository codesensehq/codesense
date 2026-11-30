// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/shared/lib/local-profile-session", () => ({
  rendererPrincipal: vi.fn(async () => "42"),
}));

import { windowConfirmMainFlush } from "./commands";

beforeEach(() => invoke.mockReset());

it("the confirm names the profile this renderer applied its seqs for", async () => {
  invoke.mockResolvedValue(undefined);
  await windowConfirmMainFlush([4]);
  expect(invoke).toHaveBeenCalledWith("window_confirm_main_flush", {
    seqs: [4],
    expectedPrincipal: "42",
  });
});
