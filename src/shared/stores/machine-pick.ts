// SPDX-License-Identifier: MIT
/**
 * The machine a surface asked Machines to pick: an offline agent tile's Machine settings opens
 * Machines with that machine's row picked. `seq` counts each ask, so asking again for the same
 * machine picks its row again.
 */
import { create } from "zustand";

interface MachinePickState {
  machineId: string | null;
  seq: number;
}

export const useMachinePick = create<MachinePickState>(() => ({ machineId: null, seq: 0 }));

export function pickMachine(machineId: string): void {
  useMachinePick.setState((s) => ({ machineId, seq: s.seq + 1 }));
}

export function clearMachinePick(): void {
  useMachinePick.setState({ machineId: null });
}
