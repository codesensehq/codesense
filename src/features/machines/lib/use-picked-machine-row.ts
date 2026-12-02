// SPDX-License-Identifier: MIT
/**
 * Whether Machines was asked to pick this row (`openMachines(machineId)`): the picked row scrolls
 * into view each time it is asked for, and reads as picked until another is.
 */
import { useEffect, type RefObject } from "react";

import { useMachinePick } from "@/shared/stores/machine-pick";

export function usePickedMachineRow(machineId: string, rowRef: RefObject<HTMLElement | null>) {
  const picked = useMachinePick((s) => s.machineId === machineId);
  const seq = useMachinePick((s) => s.seq);
  useEffect(() => {
    if (picked) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [picked, seq, rowRef]);
  return picked;
}
