// SPDX-License-Identifier: MIT
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { tabFaceOfKey } from "../components/tile-tab-faces";
import {
  appIdTitle,
  appTileKeyOf,
  appTileNameOfKey,
  appTileOfPath,
  appTileTitle,
  isReloadChord,
} from "./app-tile-title";

const MANIFEST = parse(`app: gmail
title: Gmail
tiles:
  - file: tiles/inbox.html
    title: Inbox
    actions: {}
  - file: tiles/compose.html
    actions: {}
  - tiles/legacy.html
`);

describe("app tile titles", () => {
  it("finds an app tile in a package wherever the package sits", () => {
    expect(appTileOfPath("apps/gmail/tiles/inbox.html")).toEqual({
      packageDir: "apps/gmail",
      app: "gmail",
      file: "tiles/inbox.html",
    });
    expect(appTileOfPath("/u/private/content/apps/github-prs/tiles/pulls.html")).toEqual({
      packageDir: "/u/private/content/apps/github-prs",
      app: "github-prs",
      file: "tiles/pulls.html",
    });
    expect(appTileOfPath("apps/gmail/inbox.html")).toBeNull();
    expect(appTileOfPath("apps/gmail/tiles/notes.md")).toBeNull();
    expect(appTileOfPath("docs/tiles/inbox.html")).toBeNull();
  });

  it("reads the app's title, then the tile's, and never the file", () => {
    expect(appTileTitle(MANIFEST, "gmail", "tiles/inbox.html")).toBe("Gmail Inbox");
    expect(appTileTitle(MANIFEST, "gmail", "tiles/compose.html")).toBe("Gmail");
    expect(appTileTitle(MANIFEST, "gmail", "tiles/legacy.html")).toBe("Gmail");
    expect(appTileTitle({ app: "github-prs" }, "github-prs", "tiles/pulls.html")).toBe(
      "Github Prs",
    );
    expect(appTileTitle(null, "starter", "tiles/items.html")).toBe("Starter");
    expect(appIdTitle("my_app-two")).toBe("My App Two");
  });

  it("names an app tile's tab by its app until the manifest is read, with no folder", () => {
    for (const key of [
      "doc:acme:docs/apps/gmail/tiles/inbox.html",
      "docpath:acme:docs//u/private/content/apps/gmail/tiles/inbox.html",
    ]) {
      expect(appTileNameOfKey(key)).toBe("Gmail");
      const face = tabFaceOfKey(key);
      expect(face.name).toBe("Gmail");
      expect(face.folder).toBeUndefined();
      expect(face.fullName).toBe("Gmail");
    }
    expect(appTileNameOfKey("doc:acme:docs/notes/inbox.html")).toBeNull();
    expect(tabFaceOfKey("doc:acme:docs/notes/inbox.html").name).toBe("inbox.html");
  });
});

describe("one identity per app tile", () => {
  it("turns a doc or docpath key of an app page into its app tile key", () => {
    expect(appTileKeyOf("doc:acme/app:core/apps/github-prs/tiles/pulls.html")).toBe(
      "app:team:acme/app:core/github-prs/pulls",
    );
    expect(
      appTileKeyOf(
        "docpath:acme:core//h/users/42/scratch/orgs/acme/app/content/apps/gmail/tiles/inbox.html",
      ),
    ).toBe("app:private:acme/app/gmail/inbox");
    for (const other of [
      "doc:acme:core/notes/plan.md",
      "doc:acme:core/apps/gmail/inbox.html",
      "doc:acme:core/x/apps/gmail/tiles/inbox.html",
      "docpath:acme:core//work/repo/content/apps/gmail/tiles/inbox.html",
      "app:private:acme/gmail/inbox",
    ])
      expect(appTileKeyOf(other), other).toBeNull();
  });

  it("names an app tile by its app until it is resolved", () => {
    const face = tabFaceOfKey("app:private:acme/github-prs/pulls");
    expect(face.kind).toBe("app");
    expect(face.name).toBe("Github Prs");
  });

  it("reads ⌘R or Ctrl+R alone as reload", () => {
    expect(isReloadChord({ key: "r", metaKey: true })).toBe(true);
    expect(isReloadChord({ key: "R", ctrlKey: true })).toBe(true);
    expect(isReloadChord({ key: "r", metaKey: true, shiftKey: true })).toBe(false);
    expect(isReloadChord({ key: "r" })).toBe(false);
  });
});
