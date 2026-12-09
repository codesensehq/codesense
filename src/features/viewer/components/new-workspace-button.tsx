// SPDX-License-Identifier: MIT
import { Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { withErrorToast } from "@/shared/lib/with-error-toast";

import { useOpensInBottom } from "../lib/cli-workspace/store/terminal-selectors";
import { newNamedWorkspace } from "../lib/named-workspaces-app";
import { newWorkspaceLabel } from "../lib/terminal-column";

/** The + that makes an "Untitled n" workspace, one per press. */
export function NewWorkspaceButton({ teamKey }: { teamKey: string }) {
  const label = newWorkspaceLabel(useOpensInBottom());
  // One workspace per press: a second click while the first is made does nothing.
  const [making, setMaking] = useState(false);
  const make = () => {
    if (making) return;
    setMaking(true);
    withErrorToast(
      newNamedWorkspace(teamKey).finally(() => setMaking(false)),
      "Couldn't make a workspace: ",
    );
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          aria-disabled={making || undefined}
          data-testid="strip-new-workspace"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={make}
        >
          <Plus aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
