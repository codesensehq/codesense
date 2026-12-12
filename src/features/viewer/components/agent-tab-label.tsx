// SPDX-License-Identifier: MIT
import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import type { AgentFace } from "@/features/viewer/lib/agent-list-view";
import type { TabRing } from "@/features/viewer/lib/tab-status-ring";
import type { StatusMarkKind } from "@/shared/lib/status-mark";

/** A tab face, and the box it sits in: room for the active face's ring, so selecting a tab
 *  never shifts its name. */
const TAB_FACE = 20;
const TAB_FACE_BOX = 22;

/**
 * An agent's face as a terminal tab wears it: no role piece (the agents pane and the pills
 * carry that), the live status dot on its lower-right corner, cut out by the tab's own
 * background. The active tab's face is ringed in its workspace's team colour; the rest sit
 * muted until hovered or focused.
 */
export function TabFace({
  face,
  active,
  status,
  ring,
  title,
  tag,
  present,
}: {
  face: AgentFace;
  active: boolean;
  /** Its number among running agents wearing the same face. */
  tag?: number;
  /** The status dot, placed on the face's corner. */
  status?: React.ReactNode;
  /** The status ring around the face, in place of the dot: its mark, and the words for it. */
  ring?: { ring: TabRing; mark: StatusMarkKind; label?: string } | null;
  title?: string;
  /** The person let it use their apps: it wears the present ring, as its face in the list does. */
  present?: boolean;
}): React.JSX.Element {
  return (
    <span
      className="cs-agent-identity ag-tab-face shrink-0"
      data-active={active ? "" : undefined}
      data-present={present || undefined}
      style={{ width: TAB_FACE_BOX, height: TAB_FACE_BOX }}
      title={title}
    >
      <AgentFaceView face={face} size={TAB_FACE} tag={tag} />
      {ring && <TabStatusRing {...ring} />}
      {status && <span className="ag-tab-face-status">{status}</span>}
    </span>
  );
}

/** A status ring around a tab's face: `working` pulses unless reduced motion is on. It carries
 *  the status mark it stands for, as the corner dot did. */
export function TabStatusRing({
  ring,
  mark,
  label,
}: {
  ring: TabRing;
  mark: StatusMarkKind;
  label?: string;
}) {
  return (
    <span
      className="ag-tab-face-ring"
      data-ring={ring}
      data-mark={mark}
      data-agent-tab-mark=""
      role="img"
      aria-label={label || ring}
    />
  );
}

/** Keep text beside the face even when the tab strip overflows. */
const MIN_NAME_PX = 26;

export function AgentTabLabel({
  face,
  tag,
  name,
  nameId,
  fullName,
  progressTitle = false,
  active,
  status,
  onDoubleClick,
}: {
  face: AgentFace;
  tag?: number;
  name: string;
  nameId: string;
  fullName?: string;
  progressTitle?: boolean;
  /** The tab is the selected one: its face is ringed. */
  active: boolean;
  /** The status dot, drawn over the face's corner. */
  status: React.ReactNode;
  onDoubleClick: (e: React.MouseEvent) => void;
}): React.JSX.Element {
  return (
    <>
      <TabFace face={face} tag={tag} active={active} status={status} title={fullName ?? name} />
      <span
        id={nameId}
        className="cursor-pointer truncate"
        style={{
          minWidth: MIN_NAME_PX,
          maxWidth: "24ch",
          width: progressTitle ? "24ch" : undefined,
        }}
        title={fullName ?? name}
        aria-label={fullName ?? name}
        onDoubleClick={onDoubleClick}
      >
        {name}
      </span>
    </>
  );
}
