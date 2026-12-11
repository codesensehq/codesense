// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@/shared/lib/local-profile-session", () => ({
  rendererPrincipal: async () => "7",
}));

import { loadAppState } from "./commands";

describe("loadAppState", () => {
  beforeEach(() => invokeMock.mockReset());

  it("shares one read between the callers that ask while it is in flight", async () => {
    let finish!: (raw: string) => void;
    invokeMock.mockReturnValue(new Promise<string>((resolve) => (finish = resolve)));
    const config = loadAppState();
    const org = loadAppState();
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    finish('{"org":{}}');
    expect(await config).toBe('{"org":{}}');
    expect(await org).toBe('{"org":{}}');
    expect(invokeMock).toHaveBeenCalledWith("load_app_state", { expectedPrincipal: "7" });
  });

  it("reads afresh once the last read has settled", async () => {
    invokeMock.mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    expect(await loadAppState()).toBe("first");
    expect(await loadAppState()).toBe("second");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});
