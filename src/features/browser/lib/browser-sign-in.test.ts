// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { isGoogleSignIn } from "./browser-sign-in";

describe("isGoogleSignIn", () => {
  it("knows Google's sign-in pages, a site's sign-in popup and the rejection page", () => {
    for (const url of [
      "https://accounts.google.com/signin",
      "https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fmail.google.com",
      "https://accounts.google.com/ServiceLogin?service=mail",
      "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fa.example",
      "https://accounts.google.com/signin/rejected?rrk=46",
    ]) {
      expect(isGoogleSignIn(url), url).toBe(true);
    }
  });

  it("leaves every other page alone", () => {
    for (const url of [
      undefined,
      "",
      "about:blank",
      "https://mail.google.com/mail/u/0/",
      "https://accounts.google.com/",
      "https://accounts.google.com/signinx",
      "http://accounts.google.com/signin",
      "https://accounts.google.com.example/signin",
      "https://example.com/signin",
    ]) {
      expect(isGoogleSignIn(url), String(url)).toBe(false);
    }
  });
});
