// SPDX-License-Identifier: MIT
/**
 * The two-window e2e driver's door (`tests/windows/`), registered in `main` only by
 * `App.tsx`'s `webdriver` block: `seed(options?)` gives a fresh home the probe org and team and
 * returns the probe dashboard's path, the org's slug and the team's name; with `activeTeam` it
 * then makes that team `main`'s active team, as a team click does, and shows its terminal
 * section, as an agent's launch does. `open({id, probe?})` opens
 * `pane-<id>` (on the probe route when `probe` is given) and returns its label. A spec then
 * switches to that window.
 *
 * Both call the webdriver build's `e2e_*` commands (`src-tauri/src/windows/e2e.rs`) with
 * `invoke` here rather than through `src/tauri/commands.ts`, which ships, so their names stay
 * out of the release bundle with this file (`scripts/verify-webdriver-absence.ts`).
 */
import { invoke } from "@tauri-apps/api/core";

import { applyActiveTeamSwitch } from "@/features/org/hooks/use-org-registry-sync";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

interface WindowsE2eSeed {
  /** The probe dashboard's absolute path, in the seeded team's content. */
  probeHtml: string;
  orgSlug: string;
  team: string;
}

/** What a spec asks the seed for beyond the probe org and team. `SeedOptions` in `e2e.rs` holds
 *  what the seed writes; a spec that needs more written adds an optional field on both sides.
 *  The fields here are `main`'s own, never sent to the seed. */
interface WindowsE2eSeedOptions {
  /** Make the seeded team `main`'s active team, so its terminal section and tile host show (and
   *  with them what runs only there, like the tiled terminal reconcile). The seed resolves once
   *  the tile host mounts. Off by default: `main` then keeps the team it booted with. */
  activeTeam?: boolean;
}

/** The tile host `main` mounts while a team's terminal section shows (`tile-host-mount.tsx`). */
const TILE_HOST_SELECTOR = "[data-tile-host-mount]";
// Under the WebDriver script timeout (30 s), so a spec reads this error, not that one.
const TILE_HOST_WAIT_MS = 20_000;
const TILE_HOST_POLL_MS = 100;

/** Switches `main` to the seeded team and shows its terminal section, then waits for its tile
 *  host. A fresh home's first run settles the section collapsed for a team with no tiles
 *  (`settleInitialLayout`), and the host mounts only while the section shows. */
async function showSeededTeam({ orgSlug, team }: WindowsE2eSeed): Promise<void> {
  const teamKey = buildTeamKey(orgSlug, team);
  await applyActiveTeamSwitch({ orgSlug, team });
  useViewerStore.getState().revealTerminalInPlace(teamKey);
  const until = Date.now() + TILE_HOST_WAIT_MS;
  while (!document.querySelector(TILE_HOST_SELECTOR)) {
    if (Date.now() > until) {
      const { layoutMode, terminalVisible } = useViewerStore.getState();
      throw new Error(
        `main never mounted its tile host for ${teamKey}: active team ${getActiveTeamKey()}, ` +
          `layout ${layoutMode}, terminal ${terminalVisible ? "shown" : "hidden"}`,
      );
    }
    await new Promise((r) => setTimeout(r, TILE_HOST_POLL_MS));
  }
}

interface WindowsE2eOpen {
  /** The window is labelled `pane-<id>`; letters, digits, `-` and `_` only. */
  id: string;
  /** A file to open on the probe route. */
  probe?: string;
}

export function registerWindowsE2eControl() {
  window.__CODESENSE_WINDOWS_E2E__ = {
    seed: async ({ activeTeam = false, ...options } = {}) => {
      const seeded = await invoke<WindowsE2eSeed>("e2e_seed", { options });
      if (activeTeam) await showSeededTeam(seeded);
      return seeded;
    },
    open: ({ id, probe }) => invoke<string>("e2e_open_window", { id, probe: probe ?? null }),
  };
}

declare global {
  interface Window {
    __CODESENSE_WINDOWS_E2E__?: {
      seed: (options?: WindowsE2eSeedOptions) => Promise<WindowsE2eSeed>;
      open: (options: WindowsE2eOpen) => Promise<string>;
    };
  }
}
