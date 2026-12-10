// SPDX-License-Identifier: MIT
// The tile driver bundle's entry (scripts/build-tile-driver.mjs): installs the driver in the frame
// the host injects it into.
import { installDriver } from "../src/features/dashboard/lib/tile-driver/frame-entry.ts";

installDriver(globalThis);
