// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ clear: vi.fn(), go: vi.fn(), forget: vi.fn(), list: vi.fn() }));

vi.mock("./browser-commands", () => ({
  browserClearData: engine.clear,
  browserGo: engine.go,
}));
vi.mock("./browser-library", () => ({ forgetHistory: engine.forget }));
vi.mock("./browser-records", () => ({ listHistory: engine.list }));

import { useOrgStore } from "@/shared/stores/org-store";
import { useBrowserPages } from "./browser-pages";
import { clearBrowsingData, originsOf } from "./clear-browsing-data";

const page = (key: string, url: string) => ({
  key,
  url,
  title: "",
  loading: false,
  canBack: false,
  canForward: false,
});

describe("clear browsing data", () => {
  beforeEach(() => {
    for (const f of Object.values(engine)) f.mockReset();
    engine.clear.mockResolvedValue(undefined);
    engine.go.mockResolvedValue(undefined);
    engine.forget.mockResolvedValue(undefined);
    engine.list.mockResolvedValue([
      {
        id: "h1",
        url: "https://a.example/x",
        title: "",
        visitCount: 1,
        lastVisitedAt: 1,
        by: null,
      },
      {
        id: "h2",
        url: "https://a.example/y",
        title: "",
        visitCount: 1,
        lastVisitedAt: 1,
        by: null,
      },
      { id: "h3", url: "file:///etc/passwd", title: "", visitCount: 1, lastVisitedAt: 1, by: null },
    ]);
    useOrgStore.setState({ activeOrgSlug: "acme" });
    useBrowserPages.setState({ pages: { "browser:1": page("browser:1", "https://b.example/") } });
  });

  it("names each http(s) origin once", () => {
    expect(
      originsOf([
        "https://a.example/x",
        "https://a.example/y",
        "http://c.example",
        "file:///x",
        "nope",
      ]),
    ).toEqual(["https://a.example", "http://c.example"]);
  });

  it("clears cookies and cache for the history's and open tabs' origins, then history, then reloads tabs", async () => {
    await clearBrowsingData({ cookies: true, cache: true, history: true });
    expect(engine.clear).toHaveBeenCalledWith(true, true, [
      "https://a.example",
      "https://b.example",
    ]);
    expect(engine.forget).toHaveBeenCalledWith(["h1", "h2", "h3"]);
    expect(engine.go).toHaveBeenCalledWith("browser:1", "reload");
  });

  it("history only: the engine is not asked to clear, and tabs don't reload", async () => {
    await clearBrowsingData({ cookies: false, cache: false, history: true });
    expect(engine.clear).not.toHaveBeenCalled();
    expect(engine.forget).toHaveBeenCalled();
    expect(engine.go).not.toHaveBeenCalled();
  });

  it("cache only keeps history and doesn't reload", async () => {
    await clearBrowsingData({ cookies: false, cache: true, history: false });
    expect(engine.clear).toHaveBeenCalledWith(false, true, expect.any(Array));
    expect(engine.forget).not.toHaveBeenCalled();
    expect(engine.go).not.toHaveBeenCalled();
  });
});
