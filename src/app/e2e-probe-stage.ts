// SPDX-License-Identifier: MIT
// The probe's handshake stages, apart from the probe route so the wdio driver can import them
// without pulling in React or the viewer.

/** The handshake stages in the order a probe passes them. */
export type ProbeStage = "frame" | "ready" | "visibility" | "read" | "done";

/** The first stage `results` still lacks, or `done`: where a stalled probe stopped. */
export function probeStage(results: Record<string, string>): ProbeStage {
  if (!results.frame) return "frame";
  if (!results.ready) return "ready";
  if (results.visibility?.split(",").at(-1) !== "true") return "visibility";
  if (!("read" in results)) return "read";
  return "done";
}

/**
 * Whether a probe has got past `stage`: what a wait for that stage ends on. Unlike comparing
 * `probeStage` it holds when `visibility` ends true and then goes false before `read`, and for
 * a finished probe whose visibility ends false.
 */
export function probeReached(
  stage: Exclude<ProbeStage, "done">,
  results: Record<string, string>,
): boolean {
  switch (stage) {
    case "frame":
      return Boolean(results.frame);
    case "ready":
      return Boolean(results.ready);
    case "visibility":
      return "read" in results || results.visibility?.split(",").includes("true") === true;
    case "read":
      return "read" in results;
  }
}
