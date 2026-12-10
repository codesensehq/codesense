// SPDX-License-Identifier: MIT
// The bundle's entry: installs the driver in the frame it is injected into.
import { installDriver, type DriverWindow } from "./frame-entry";

installDriver(globalThis as unknown as DriverWindow);
