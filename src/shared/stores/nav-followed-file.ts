// SPDX-License-Identifier: MIT
/**
 * The file the nav shows as selected for a team when its tiles hold the files: the one the person
 * last focused, or revealed from a tab, which no viewer tab says. Window-local and not saved.
 */
import { create } from "zustand";

interface NavFollowedFileState {
  byTeam: Readonly<Record<string, string>>;
  /** Sets `teamKey`'s followed file; null clears it. */
  setFollowed(teamKey: string, path: string | null): void;
}

export const useNavFollowedFile = create<NavFollowedFileState>((set) => ({
  byTeam: {},
  setFollowed: (teamKey, path) =>
    set((s) => {
      if ((s.byTeam[teamKey] ?? null) === path) return s;
      const { [teamKey]: _gone, ...rest } = s.byTeam;
      return { byTeam: path === null ? rest : { ...rest, [teamKey]: path } };
    }),
}));
