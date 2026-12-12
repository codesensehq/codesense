// SPDX-License-Identifier: MIT
/**
 * What the open-work strip tests' mocked modules read and record. It imports nothing from the app,
 * so a mock factory can load it while the modules it mocks are still loading.
 */
import { vi } from "vitest";

import type { PillCrew } from "../hooks/use-workspace-crews";
import type { NeedsYouRow } from "../lib/workspace-header-model";

export const strip = {
  tiles: true,
  needs: [] as NeedsYouRow[],
  crews: new Map<string, PillCrew>(),
  stories: {} as Record<string, string>,
  hide: vi.fn(),
  closeAndKeep: vi.fn(async () => ({ closed: true, ended: [] })),
  toggleTerminal: vi.fn(),
};
