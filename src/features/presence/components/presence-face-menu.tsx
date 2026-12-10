// SPDX-License-Identifier: MIT
/**
 * An agent's face, wherever presence draws it (its cursor, a tile's header, a tab's pill, the
 * Agents tab), as the person's control over it: "Let <agent> use my apps" or Take back, Hide,
 * and Take back all. A waiting agent's face carries its ✋.
 */
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AgentFaceView } from "@/features/viewer/components/agent-identity";

import {
  letUse,
  presenceDraws,
  setHidden,
  takeBack,
  takeBackAll,
  usePresenceControl,
} from "../lib/presence-control";
import type { PresenceItem } from "../lib/presence-item";

/** The face's size in a cursor or a tile's header. */
const MID_FACE_PX = 28;

export function PresenceFaceMenu({
  item,
  size = MID_FACE_PX,
}: {
  item: Pick<PresenceItem, "role" | "persona" | "waiting">;
  size?: number;
}) {
  const control = usePresenceControl(item);
  const { badge } = presenceDraws(control, item.waiting !== null);
  const name = item.persona.name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="relative rounded-full"
          aria-label={`${name}${control.present ? ", using your apps" : ""}${badge ? ", needs you" : ""}`}
          data-testid="presence-face"
          data-present={control.present ? "true" : "false"}
        >
          <AgentFaceView face={item.persona.face} size={size} />
          {badge && (
            <span className="absolute -right-1 -top-1 text-xs" aria-hidden="true">
              ✋
            </span>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {control.present ? (
          <DropdownMenuItem onSelect={() => takeBack(item)}>Take back</DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => letUse(item)}>Let {name} use my apps</DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => setHidden(item, !control.hidden)}>
          {control.hidden ? `Show ${name}` : `Hide ${name}`}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => takeBackAll()}>Take back all</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
