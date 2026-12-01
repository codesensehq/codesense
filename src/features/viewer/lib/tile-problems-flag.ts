// SPDX-License-Identifier: MIT
/**
 * The tiles flag for the tile problem bodies: with it off, a tile shows today's states and none
 * of the problem bodies mount. Read once; a body renders today's state until it is read.
 */
import { useEffect, useState } from "react";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";

let flag: boolean | null = null;
let read: Promise<boolean> | null = null;

function readFlag(): Promise<boolean> {
  read ??= (async () => {
    try {
      flag = await tilesEnabled();
    } catch {
      flag = false;
    }
    return flag;
  })();
  return read;
}

/** Whether the tile problem bodies show: false until the flag is read, and while it is off. */
export function useTileProblemsFlag(): boolean {
  const [on, setOn] = useState(flag === true);
  useEffect(() => {
    let live = true;
    void readFlag().then((value) => {
      if (live) setOn(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return on;
}

export function resetTileProblemsFlagForTests(): void {
  flag = null;
  read = null;
}
