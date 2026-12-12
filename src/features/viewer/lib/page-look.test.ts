// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const STORAGE_KEY = "codesense:file-page-look";

async function load() {
  vi.resetModules();
  return import("./page-look");
}

beforeEach(() => {
  localStorage.clear();
});

describe("the page look of a file type", () => {
  it("opens PDF Classic and Word and Excel Match theme until chosen otherwise", async () => {
    const { pageLookOf } = await load();
    expect(pageLookOf("pdf")).toBe("classic");
    expect(pageLookOf("doc")).toBe("match");
    expect(pageLookOf("sheet")).toBe("match");
  });

  it("is remembered for the type it was chosen for and no other", async () => {
    const { pageLookOf, setPageLook } = await load();
    setPageLook("doc", "classic");
    expect(pageLookOf("doc")).toBe("classic");
    expect(pageLookOf("pdf")).toBe("classic");
    expect(pageLookOf("sheet")).toBe("match");
    setPageLook("pdf", "match");
    expect(pageLookOf("pdf")).toBe("match");
    expect(pageLookOf("doc")).toBe("classic");
  });

  it("survives a restart", async () => {
    const first = await load();
    first.setPageLook("doc", "classic");
    first.setPageLook("pdf", "match");
    const restarted = await load();
    expect(restarted.pageLookOf("doc")).toBe("classic");
    expect(restarted.pageLookOf("pdf")).toBe("match");
    expect(restarted.pageLookOf("sheet")).toBe("match");
  });

  it("tells its listeners when it changes", async () => {
    const { setPageLook, subscribePageLook } = await load();
    const listener = vi.fn();
    const stop = subscribePageLook(listener);
    setPageLook("doc", "classic");
    expect(listener).toHaveBeenCalledTimes(1);
    setPageLook("doc", "classic");
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    setPageLook("doc", "match");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("ignores a stored value it does not know", async () => {
    localStorage.setItem(STORAGE_KEY, "not json");
    expect((await load()).pageLookOf("doc")).toBe("match");
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ doc: "neon", pdf: "match", sheet: 3 }));
    const { pageLookOf } = await load();
    expect(pageLookOf("doc")).toBe("match");
    expect(pageLookOf("pdf")).toBe("match");
    expect(pageLookOf("sheet")).toBe("match");
  });
});
