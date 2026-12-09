// SPDX-License-Identifier: MIT
import type { HTMLAttributes } from "react";

import { cn } from "@/lib/utils";
import { AGENT_ACTIVITY, type AgentActivityState } from "@/shared/lib/agent-activity";

import { StatusMark } from "./status-mark";

export interface AgentActivityIconProps extends Omit<
  HTMLAttributes<HTMLSpanElement>,
  "children" | "role"
> {
  state: AgentActivityState;
  /** The glyph's box in CSS px. Default 9 (the Agents list's face badge). */
  size?: number;
  /** Words to say instead of the state's own label (a count, a qualifier). */
  label?: string;
  /** Beside words that already say the state: the icon is decoration, with no name of its own. */
  decorative?: boolean;
  "data-testid"?: string;
}

/**
 * The one agent-activity icon: the state's glyph from {@link AGENT_ACTIVITY}, as a labelled
 * image. `data-state` names the state and `data-icon` the glyph, so any two surfaces showing one
 * agent can be checked to agree.
 */
export function AgentActivityIcon({
  state,
  size = 9,
  label,
  decorative = false,
  className,
  ...rest
}: AgentActivityIconProps): React.JSX.Element {
  const look = AGENT_ACTIVITY[state];
  const words = label ?? look.label;
  const a11y = decorative
    ? { "aria-hidden": true as const }
    : { role: "img", "aria-label": words, title: words };
  return (
    <span
      {...rest}
      {...a11y}
      data-activity-icon=""
      data-state={state}
      data-icon={look.icon}
      className={cn("inline-flex shrink-0", className)}
    >
      <StatusMark mark={look.icon} size={size} />
    </span>
  );
}
