// SPDX-License-Identifier: MIT
/**
 * An agent's face, wherever presence draws it (its cursor, a tile's header, a tab's pill, the
 * agent list), as the person's control over it: "Let <agent> use my apps" or Take it back, Follow
 * (see it work, until a click or Esc), Hide, and Take back all. A waiting agent's face carries its ✋. `presenceMenuActions` is the one list
 * of those actions, for any menu that offers them (the agent list's row menu, for keys).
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
  type PresenceControl,
} from "../lib/presence-control";
import { followAgent, stopFollowing, usePresenceFollow } from "../lib/presence-follow";
import type { PresenceItem } from "../lib/presence-item";

/** The face's size in a cursor or a tile's header. */
const MID_FACE_PX = 28;

/** One action on an agent's presence, for a menu. `separated` starts a new group. */
interface PresenceMenuAction {
  label: string;
  run: () => void;
  separated?: true;
}

/** The person's actions on `item`'s presence, given its setting now. */
export function presenceMenuActions(
  item: Pick<PresenceItem, "role" | "persona"> & Partial<Pick<PresenceItem, "session">>,
  control: PresenceControl,
  following: string | null = null,
): PresenceMenuAction[] {
  const name = item.persona.name;
  const session = item.session;
  return [
    control.present
      ? { label: "Take it back", run: () => takeBack(item) }
      : { label: `Let ${name} use my apps`, run: () => letUse(item) },
    // Following shows the person where the agent works; it is their ask, never the agent's.
    ...(session
      ? [
          following === session
            ? { label: "Stop following", run: () => stopFollowing() }
            : { label: `Follow ${name}`, run: () => followAgent(session) },
        ]
      : []),
    control.hidden
      ? { label: `Show ${name}`, run: () => setHidden(item, false) }
      : { label: `Hide ${name}`, run: () => setHidden(item, true) },
    { label: "Take back all", run: () => takeBackAll(), separated: true },
  ];
}

export function PresenceFaceMenu({
  item,
  size = MID_FACE_PX,
}: {
  item: Pick<PresenceItem, "role" | "persona" | "waiting"> & Partial<Pick<PresenceItem, "session">>;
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
      <PresenceMenuContent item={item} control={control} />
    </DropdownMenu>
  );
}

/** The face menu's items, for a trigger of the caller's own (the agent list's face). */
export function PresenceMenuContent({
  item,
  control,
}: {
  item: Pick<PresenceItem, "role" | "persona"> & Partial<Pick<PresenceItem, "session">>;
  control: PresenceControl;
}) {
  const following = usePresenceFollow((s) => s.session);
  return (
    <DropdownMenuContent align="start">
      {presenceMenuActions(item, control, following).map((action) => [
        action.separated && <DropdownMenuSeparator key={`${action.label}-sep`} />,
        <DropdownMenuItem key={action.label} onSelect={action.run}>
          {action.label}
        </DropdownMenuItem>,
      ])}
    </DropdownMenuContent>
  );
}
