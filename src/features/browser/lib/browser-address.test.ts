// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  addressToUrl,
  KEYCHAIN_WAIT,
  refusedText,
  openingText,
  pageTabName,
  SEARCH_URL,
  splitUrl,
} from "./browser-address";

describe("addressToUrl", () => {
  it("loads an address, adding https to a bare host", () => {
    expect(addressToUrl("example.com")).toBe("https://example.com");
    expect(addressToUrl("  news.example.org/a?b=1 ")).toBe("https://news.example.org/a?b=1");
    expect(addressToUrl("https://example.com/x")).toBe("https://example.com/x");
    expect(addressToUrl("http://example.com")).toBe("http://example.com");
  });

  it("keeps http for this machine and an IP", () => {
    expect(addressToUrl("localhost:1420")).toBe("http://localhost:1420");
    expect(addressToUrl("203.0.113.4/admin")).toBe("http://203.0.113.4/admin");
  });

  it("searches anything else", () => {
    expect(addressToUrl("how do tiles work")).toBe(`${SEARCH_URL}how%20do%20tiles%20work`);
    expect(addressToUrl("tiles")).toBe(`${SEARCH_URL}tiles`);
  });

  it("opens no file, data or script address, and never searches for one", () => {
    for (const typed of [
      "file:///etc/hosts",
      "data:text/html,<b>x</b>",
      "javascript:alert(1)",
      "tauri://localhost",
      "chrome://settings",
      "about:settings",
    ]) {
      expect(addressToUrl(typed), typed).toBeNull();
    }
  });

  it("searches a word with a colon, and keeps a host with a port", () => {
    expect(addressToUrl("re:invent")).toBe(`${SEARCH_URL}re%3Ainvent`);
    expect(addressToUrl("about:blank")).toBe("about:blank");
  });

  it("does nothing for a web address that can't load", () => {
    expect(addressToUrl("https://")).toBeNull();
  });

  it("does nothing for nothing typed", () => {
    expect(addressToUrl("   ")).toBeNull();
  });
});

describe("the address as shown", () => {
  it("splits host from the rest and says whether it is secure", () => {
    expect(splitUrl("https://example.com/a?b#c")).toEqual({
      host: "example.com",
      rest: "/a?b#c",
      secure: true,
    });
    expect(splitUrl("http://example.com/")).toEqual({
      host: "example.com",
      rest: "",
      secure: false,
    });
    expect(splitUrl("about:blank").secure).toBeNull();
  });

  it("names a tab by its title, else its host, else New tab", () => {
    expect(pageTabName(undefined)).toBe("New tab");
    expect(pageTabName({ url: "https://example.com/x", title: "Example" })).toBe("Example");
    expect(pageTabName({ url: "https://example.com/x", title: "https://example.com/x" })).toBe(
      "example.com",
    );
    expect(pageTabName({ url: "about:blank", title: "" })).toBe("New tab");
  });

  it("says a loading page waits on the Keychain while it does, and only while loading", () => {
    const held = {
      url: "https://example.com/",
      title: "",
      loading: true,
      waitingForKeychain: true,
    };
    expect(pageTabName(held)).toBe(KEYCHAIN_WAIT);
    expect(pageTabName({ ...held, loading: false })).toBe("example.com");
    expect(pageTabName({ ...held, waitingForKeychain: false })).toBe("example.com");
  });
});

describe("the stage while the engine starts", () => {
  it("names the site a restored tab opens", () => {
    expect(openingText("https://news.ycombinator.com/item?id=1")).toBe(
      "Opening news.ycombinator.com…",
    );
    expect(openingText("http://localhost:3000/")).toBe("Opening localhost:3000…");
  });

  it("says the browser is starting when the tab has no site yet", () => {
    expect(openingText(null)).toBe("Starting the browser…");
    expect(openingText("")).toBe("Starting the browser…");
  });
});

describe("refusedText", () => {
  it("says which kind of address the Browser won't open", () => {
    expect(refusedText("file:///etc/hosts")).toBe("The Browser won't open file: addresses.");
    expect(refusedText("JavaScript:alert(1)")).toBe(
      "The Browser won't open javascript: addresses.",
    );
    expect(refusedText("https://")).toBe("That isn't a web address the Browser can open.");
  });

  it("says nothing for an address it opens, a search or nothing typed", () => {
    for (const typed of ["example.com", "https://example.com", "about:blank", "re:invent", " "]) {
      expect(refusedText(typed), typed).toBeNull();
    }
  });
});
