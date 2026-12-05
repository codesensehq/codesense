// SPDX-License-Identifier: MIT
/**
 * Every row action the dock's agents list offers, and what Live does with it: the menu item that
 * carries it, or why Live drops it. Live's rows are the dock's rows (`AgentsTreeView`), so steering
 * an agent needs no dock. `live-actions.test.ts` renders a row's menu and walks this list.
 */
export type LiveAction = { action: string; menuItem: string } | { action: string; dropped: string };

export const LIVE_ACTIONS: readonly LiveAction[] = [
  { action: "Quick view", menuItem: "Quick view" },
  { action: "Go to the agent's tab", menuItem: "Go to terminal" },
  { action: "Show a tabless session", menuItem: "Show" },
  { action: "Interrupt", menuItem: "Interrupt" },
  { action: "Go to the launcher", menuItem: "Go to Lead" },
  { action: "Message in inbox", menuItem: "Message in inbox" },
  { action: "Open inbox", menuItem: "Open inbox" },
  { action: "Open story", menuItem: "Open story" },
  { action: "Launch under", menuItem: "Launch agent under Ann…" },
  { action: "Stop", menuItem: "Stop…" },
  { action: "Show in Agent management", menuItem: "Show in Agent management" },
  { action: "Hide tab", dropped: "Live goes to tabs; it never hides one" },
  { action: "Pin", dropped: "Live has no Pinned group" },
];
