// SPDX-License-Identifier: MIT
import { Cloud, CloudDrizzle, CircleSlash, Sun } from "lucide-react";

import { AGENT_MOOD_WORDS, type AgentMood } from "@/shared/lib/agent-mood";

const GLYPHS = {
  sunny: Sun,
  cloudy: Cloud,
  struggling: CloudDrizzle,
  blocked: CircleSlash,
} as const;

/** The mood on an agent's face: a 14px disc with a 12px glyph. It sits at the bottom right, and
 *  at the top right while the status dot there is the amber ?. A steady agent has none. */
export function AgentMoodBadge({
  mood,
  topRight,
}: {
  mood: AgentMood;
  topRight: boolean;
}): React.JSX.Element {
  const Glyph = GLYPHS[mood];
  return (
    <span
      className="ag-mood"
      data-mood={mood}
      data-corner={topRight ? "top-right" : "bottom-right"}
      role="img"
      aria-label={AGENT_MOOD_WORDS[mood]}
      title={AGENT_MOOD_WORDS[mood]}
    >
      <Glyph size={12} strokeWidth={2} aria-hidden />
    </span>
  );
}
