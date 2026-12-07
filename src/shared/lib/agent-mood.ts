// SPDX-License-Identifier: MIT
// An agent's mood, as it reports it through `signal_progress`: the badge on its face. A steady
// agent reports none, and a steady agent shows no badge.

export const AGENT_MOODS = ["sunny", "cloudy", "struggling", "blocked"] as const;
export type AgentMood = (typeof AGENT_MOODS)[number];

/** The mood in words, for the badge's name. */
export const AGENT_MOOD_WORDS: Record<AgentMood, string> = {
  sunny: "Going well",
  cloudy: "Slowing down",
  struggling: "Struggling",
  blocked: "Blocked",
};

/** A reported mood, or none: anything the list does not know reads as steady. */
export function readAgentMood(value: unknown): AgentMood | null {
  return AGENT_MOODS.find((mood) => mood === value) ?? null;
}
