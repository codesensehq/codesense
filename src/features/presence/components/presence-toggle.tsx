// SPDX-License-Identifier: MIT
/**
 * An agent's presence, as one button: "Let <agent> use my apps" or "Take it back", the same
 * setting its face menu sets (`letUse`, `takeBack`). Presence is one agent at a time, so letting
 * this one in takes any other back. Its chat's header holds it.
 */
import { MousePointer2 } from "lucide-react";

import { letUse, takeBack, usePresenceControl } from "../lib/presence-control";

export function PresenceToggle({
  role,
  name,
  className,
}: {
  /** The agent's role key (`roleKeyOf`): the setting is kept per role. */
  role: string;
  name: string;
  className?: string;
}) {
  const present = usePresenceControl({ role }).present;
  const label = present ? "Take it back" : `Let ${name} use my apps`;
  return (
    <button
      type="button"
      className={className}
      aria-pressed={present}
      aria-label={label}
      title={present ? `${label}: ${name} stops using your apps` : `${label} (cursor and actions)`}
      data-presence-toggle={present ? "on" : "off"}
      onClick={(e) => {
        e.stopPropagation();
        if (present) takeBack({ role });
        else letUse({ role });
      }}
    >
      <MousePointer2 size={13} aria-hidden />
    </button>
  );
}
