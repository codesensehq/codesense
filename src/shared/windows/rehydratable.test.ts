// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { AGENTS_VIRTUAL_PATH } from "@/features/agents/agents-virtual-tab";
import { SOURCE_REPOS_VIRTUAL_PATH } from "@/features/dashboard/source-repos-virtual-tab";
import { DASHBOARDS_VIRTUAL_PATH } from "@/features/dashboard-publishing/dashboards-virtual-tab";
import { WORKSPACES_VIRTUAL_PATH } from "@/features/org/lib/open-workspaces";
import { ROUTINES_VIRTUAL_PATH } from "@/features/routines/routines-virtual-tab";
import { SCRATCH_SPACE_VIRTUAL_PATH } from "@/features/scratch-space/scratch-space-virtual-tab";
import { SETTINGS_VIRTUAL_PATH } from "@/features/settings/lib/open-settings-tab";
import { MACHINES_VIRTUAL_PATH } from "@/features/shell/machines-virtual-tab";
import { MANAGE_TEAMS_VIRTUAL_PATH } from "@/features/shell/manage-teams-virtual-tab";
import { resolveVirtualTab } from "@/shared/lib/virtual-viewer-registry";

import REHYDRATABLE_VIRTUAL from "../../../src-tauri/src/windows/fixtures/rehydratable-virtual.json";
import { registerVirtualTabs } from "./boot-inventory";
import { isRehydratable } from "./rehydratable";

describe("isRehydratable", () => {
  it("lists only prefixes a satellite registers at boot", () => {
    registerVirtualTabs();
    for (const entry of REHYDRATABLE_VIRTUAL) {
      expect(resolveVirtualTab(entry), entry).not.toBeNull();
    }
  });

  it("refuses the tabs that manage app or team state through main or watch main's active tab", () => {
    for (const path of [
      AGENTS_VIRTUAL_PATH,
      MACHINES_VIRTUAL_PATH,
      ROUTINES_VIRTUAL_PATH,
      SETTINGS_VIRTUAL_PATH,
      WORKSPACES_VIRTUAL_PATH,
      MANAGE_TEAMS_VIRTUAL_PATH,
      SOURCE_REPOS_VIRTUAL_PATH,
      DASHBOARDS_VIRTUAL_PATH,
      SCRATCH_SPACE_VIRTUAL_PATH,
    ]) {
      expect(isRehydratable(path), path).toBe(false);
    }
  });

  it("matches an entry exactly or followed by a slash, the same rows as Rust", () => {
    expect(isRehydratable("virtual://inbox-message/acme/mail/7")).toBe(true);
    expect(isRehydratable("virtual://inbox-message")).toBe(true);
    for (const path of [
      "virtual://inbox-message-search",
      "virtual://inbox-messages",
      "virtual://inbox-message?x",
      "virtual://inbox-message#x",
    ]) {
      expect(isRehydratable(path), path).toBe(false);
    }
  });

  it("lets files, dashboards and story pages move", () => {
    for (const path of ["content/mockups.html", "stories/a.md", "notes.txt"]) {
      expect(isRehydratable(path), path).toBe(true);
    }
  });
});
