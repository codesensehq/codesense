// SPDX-License-Identifier: MIT
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { tileNameOf } from "@/features/viewer/lib/tile-key-actions";
import { loadPins, replacePins } from "@/features/shell/lib/pinned-edge-store";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { getActiveTeamKey } from "@/shared/lib/team-key";

import { useAgentOpensStore } from "./agent-opens-store";

/** The status line a refused pin posts under the right slot, where no bar shows the pins. */
export const PIN_FIRST_FULL_LINE = "";

/**
 * "Pin <dashboard> from <repo>?": asked once when an agent tried to open a ref from another
 * context repo that this window has not pinned. Pin adds the key to the window's pins, so the
 * agent's next open lands; Cancel writes nothing. One app-wide instance, driven by
 * `agent-opens-store`; renders nothing until an open is held.
 */
export function PinFirstDialog() {
  const request = useAgentOpensStore((s) => s.pinFirst);
  const settle = useAgentOpensStore((s) => s.settlePin);

  const pin = async () => {
    if (!request) return;
    settle();
    if (!(await tilesEnabled())) return;
    const pins = await loadPins();
    if (!pins.includes(request.tileKey)) await replacePins([...pins, request.tileKey]);
  };

  return (
    <AlertDialog
      key={request?.tileKey}
      open={request !== null}
      onOpenChange={(o) => !o && settle()}
    >
      {request && (
        <AlertDialogContent data-testid="pin-first-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Pin {tileNameOf(getActiveTeamKey(), request.tileKey)} from {request.repo}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {request.agent} tried to open it. Pinning lets agents open it in this window.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants()} onClick={() => void pin()}>
              Pin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
